import { GoogleGenAI } from '@google/genai';
import type { CopilotGroundingContext } from './copilotContext.ts';

export interface CopilotMessageTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface CopilotProviderStatus {
  configured: boolean;
  provider: 'gemini' | 'unconfigured';
  model: string | null;
  requiresConfigurationMessage: string | null;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
  actuationAllowed: false;
}

export interface CopilotAnswerResult {
  answer: string;
  provider: 'gemini';
  model: string;
  generatedAtIso: string;
  dataSource: 'SIMULATED_GROUNDED_AI';
  safetyNotice: string;
}

export interface CopilotProvider {
  getStatus(): CopilotProviderStatus;
  ask(params: {
    question: string;
    history: CopilotMessageTurn[];
    context: CopilotGroundingContext;
  }): Promise<CopilotAnswerResult>;
}

const DEFAULT_GEMINI_MODEL = 'gemini-helium';

const SYSTEM_INSTRUCTION = `You are UrbanFlow Copilot, an advisory smart-city traffic intelligence assistant for Bhopal, Madhya Pradesh.

STRICT GROUNDING & HONESTY RULES:
1. Answer ONLY using the verified JSON context provided in the prompt. NEVER invent traffic counts, sensor readings, road closures, incidents, pollution reductions, fuel savings, or historical days not present in the context.
2. Always clearly distinguish that current traffic states, speeds, queues, and 15/30/60-minute forecasts come from the UrbanFlow Bhopal simulation engine and synthetic diurnal model (plus uploaded-video CV when explicitly marked CAMERA_CV_AND_SIM) — NOT live municipal sensor feeds.
3. If the operator asks about unavailable data (e.g., live CCTV RTSP feeds, municipal PWD maintenance logs, verified crash reports, multi-month historical data), explicitly state that the data source is unavailable / not connected.
4. SAFETY_BLOCK IS PERMANENTLY ENFORCED: You are advisory only. NEVER claim to have changed a traffic signal, dispatched a real emergency unit, or bypassed safety interlocks. If asked to directly control physical roadside signals, clearly refuse and explain that physical actuation is blocked by SAFETY_BLOCK.
5. Keep answers concise, crisp, operator-friendly, and structured with concrete Bhopal junction/corridor names and exact metrics from the JSON context. Format with clean short bullet points and bold labels where helpful (max ~220 words unless detailed comparison is requested).`;

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getGeminiClient(apiKey: string): GoogleGenAI {
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function buildInputText(params: {
  question: string;
  history: CopilotMessageTurn[];
  context: CopilotGroundingContext;
}): string {
  const recentHistory = params.history
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'Operator' : 'Copilot'}: ${m.content.slice(0, 600)}`)
    .join('\n');

  const sections = [
    `LIVE URBANFLOW BHOPAL CONTEXT (JSON):\n${JSON.stringify(params.context)}`,
  ];
  if (recentHistory) {
    sections.push(`RECENT CONVERSATION:\n${recentHistory}`);
  }
  sections.push(`OPERATOR QUESTION:\n${params.question}`);
  return sections.join('\n\n');
}

export class GeminiCopilotProvider implements CopilotProvider {
  private readonly model: string;

  constructor(model = DEFAULT_GEMINI_MODEL) {
    this.model = model;
  }

  getStatus(): CopilotProviderStatus {
    const key = process.env.GEMINI_API_KEY?.trim() ?? '';
    if (!key) {
      return {
        configured: false,
        provider: 'unconfigured',
        model: null,
        requiresConfigurationMessage:
          'No AI provider key is configured on the server. Set GEMINI_API_KEY in the server environment (Settings > Secrets) to enable UrbanFlow Copilot.',
        safetyLock: 'SAFETY_BLOCK_ENFORCED',
        actuationAllowed: false,
      };
    }
    return {
      configured: true,
      provider: 'gemini',
      model: this.model,
      requiresConfigurationMessage: null,
      safetyLock: 'SAFETY_BLOCK_ENFORCED',
      actuationAllowed: false,
    };
  }

  async ask(params: {
    question: string;
    history: CopilotMessageTurn[];
    context: CopilotGroundingContext;
  }): Promise<CopilotAnswerResult> {
    const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
    if (!apiKey) {
      const err = new Error(
        'AI provider is not configured on the server (GEMINI_API_KEY missing). Check Settings > Secrets.',
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 503;
      err.code = 'AI_PROVIDER_UNCONFIGURED';
      throw err;
    }

    const ai = getGeminiClient(apiKey);
    const input = buildInputText(params);

    const interaction = await ai.interactions.create({
      model: this.model,
      input,
      system_instruction: SYSTEM_INSTRUCTION,
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    });

    const text = interaction.output_text?.trim();
    if (!text) {
      const err = new Error('The AI provider returned an empty response. Please retry.') as Error & {
        statusCode?: number;
        code?: string;
      };
      err.statusCode = 502;
      err.code = 'AI_EMPTY_RESPONSE';
      throw err;
    }

    return {
      answer: text,
      provider: 'gemini',
      model: this.model,
      generatedAtIso: new Date().toISOString(),
      dataSource: 'SIMULATED_GROUNDED_AI',
      safetyNotice:
        'Advisory AI response grounded in simulated UrbanFlow Bhopal metrics. SAFETY_BLOCK prevents direct signal actuation.',
    };
  }
}

export const copilotProvider: CopilotProvider = new GeminiCopilotProvider();
