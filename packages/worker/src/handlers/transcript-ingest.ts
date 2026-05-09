import OpenAI from "openai";
import { createReadStream } from "fs";
import { writeFile, unlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { db } from "../lib/db";
import { enqueueEvaluation } from "../lib/queue";
import { logger } from "../lib/logger";
import { downloadFromS3 } from "../lib/s3";

const openai = new OpenAI({ apiKey: process.env.WHISPER_API_KEY });

export interface IngestJob {
  call_id: string;
  rep_id: string;
  org_id: string;
  s3_audio_key: string;
  duration_ms: number;
  recorded_at: string;
}

// ─── Handler ──────────────────────────────────────────────────────────────────

export async function handler(event: IngestJob) {
  const { call_id, rep_id, org_id, s3_audio_key, duration_ms, recorded_at } = event;
  const transcript_id = randomUUID();

  logger.info({ call_id, transcript_id }, "ingest.start");

  // 1. Download audio from S3 to Lambda tmp
  const tmpPath = join(tmpdir(), `${transcript_id}.mp3`);
  await downloadFromS3(s3_audio_key, tmpPath);

  // 2. Transcribe via Whisper API
  let whisperResult: OpenAI.Audio.Transcription;
  try {
    whisperResult = await openai.audio.transcriptions.create({
      file: createReadStream(tmpPath),
      model: "whisper-1",
      response_format: "verbose_json", // includes word-level timestamps
      timestamp_granularities: ["word", "segment"],
    });
  } finally {
    await unlink(tmpPath).catch(() => {}); // clean up tmp regardless
  }

  // 3. Speaker diarization — naive turn-detection (rep calls outbound = caller)
  //    Production: replace with pyannote or AssemblyAI diarization endpoint
  const segments = diarizeSegments(whisperResult);

  // 4. Build raw transcript text for evaluation pipeline
  const transcriptText = segments
    .map((s) => `[${s.speaker.toUpperCase()}]: ${s.text}`)
    .join("\n");

  // 5. Persist transcript record
  await db.query(
    `INSERT INTO transcripts
       (id, call_id, rep_id, org_id, raw_text, segments, duration_ms, recorded_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
    [
      transcript_id,
      call_id,
      rep_id,
      org_id,
      transcriptText,
      JSON.stringify(segments),
      duration_ms,
      recorded_at,
    ]
  );

  // 6. Enqueue evaluation job
  await enqueueEvaluation({
    transcript_id,
    call_id,
    rep_id,
    org_id,
    transcript_text: transcriptText,
    duration_ms,
  });

  logger.info({ call_id, transcript_id, segment_count: segments.length }, "ingest.complete");

  return { transcript_id };
}

// ─── Diarization ─────────────────────────────────────────────────────────────

interface Segment {
  speaker: "rep" | "prospect";
  start_ms: number;
  end_ms: number;
  text: string;
}

function diarizeSegments(whisper: OpenAI.Audio.Transcription): Segment[] {
  // @ts-expect-error verbose_json includes segments
  const raw = whisper.segments as Array<{ start: number; end: number; text: string }>;

  // Outbound SDR calls: caller (rep) speaks first
  // Alternate speaker assignment per segment until a real diarizer is wired in
  return raw.map((seg, i) => ({
    speaker: i % 2 === 0 ? "rep" : "prospect",
    start_ms: Math.round(seg.start * 1000),
    end_ms: Math.round(seg.end * 1000),
    text: seg.text.trim(),
  }));
}
