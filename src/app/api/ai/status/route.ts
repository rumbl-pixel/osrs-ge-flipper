import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function GET() {
  const configured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
  return NextResponse.json({ configured, model });
}
