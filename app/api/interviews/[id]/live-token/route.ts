// app/api/interviews/[id]/live-token/route.ts

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { db } from "@/lib/prisma";
import { getLiveModelConfig } from "@/lib/live-model-config";

// Covers the 1-hour resume window plus time to finish. Without a cutoff, one
// abandoned IN_PROGRESS interview could be used to request tokens forever.
const MAX_INTERVIEW_AGE_MS = 2 * 60 * 60 * 1000;

const TOKEN_LIFETIME_MS = 30 * 60 * 1000; // sessions using the token are cut off after this
const CONNECT_WINDOW_MS = 60 * 1000;      // the browser must connect within this

/**
 * POST /api/interviews/[id]/live-token
 * Issues a single-use, short-lived Gemini Live token so the browser can open
 * its WebSocket without ever seeing GEMINI_API_KEY. The client requests a new
 * one for every connection, including reconnects.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: interviewId } = await params;
    const interview = await db.interview.findUnique({
      where: { id: interviewId },
      select: { userId: true, status: true, startedAt: true },
    });

    if (!interview || interview.userId !== user.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const now = Date.now();
    if (
      interview.status !== "IN_PROGRESS" ||
      now - interview.startedAt.getTime() > MAX_INTERVIEW_AGE_MS
    ) {
      return NextResponse.json(
        { error: "Interview is no longer in progress" },
        { status: 409 }
      );
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          uses: 1,
          expireTime: new Date(now + TOKEN_LIFETIME_MS).toISOString(),
          newSessionExpireTime: new Date(now + CONNECT_WINDOW_MS).toISOString(),
          // Lock the model so a token can't be used for a pricier one; the rest
          // of the setup still comes from the browser
          bidiGenerateContentSetup: { model: getLiveModelConfig().model },
          fieldMask: "model",
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );

    if (!response.ok) {
      throw new Error(`Gemini token request failed: ${response.status} ${await response.text()}`);
    }

    const { name: token } = await response.json();
    if (!token) throw new Error("Gemini returned no token");

    return NextResponse.json({ token }, { headers: { "Cache-Control": "no-store" } });

  } catch (error) {
    console.error("❌ Error creating live token:", error);
    return NextResponse.json(
      { error: "Failed to create live token" },
      { status: 502 }
    );
  }
}
