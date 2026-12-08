import 'dotenv/config';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { userKeys } from './context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const expandHome = (p) => (p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);

export const ROOT = path.resolve(__dirname, '..');
export const STORAGE = path.join(ROOT, 'storage');
export const PROJECTS_DIR = path.join(STORAGE, 'projects');
export const MEDIA_DIR = path.join(STORAGE, 'media');
export const POSTERS_DIR = path.join(STORAGE, 'posters');
export const USERS_DIR = path.join(STORAGE, 'users');

const bool = (v) => /^(1|true|yes|on)$/i.test(String(v || ''));
// Server-wide .env keys are only used as a fallback when ALLOW_SERVER_KEYS=true (e.g. for your own account / testing).
// In normal SaaS mode every customer must bring their own keys.
const allowServerKeys = bool(process.env.ALLOW_SERVER_KEYS);
function uk(name, envName) {
  const v = userKeys()[name];
  if (v) return v;
  return allowServerKeys && envName ? (process.env[envName] || '') : '';
}

/** AI provider presets customers can choose from (all OpenAI-compatible except Claude). */
export const AI_PRESETS = {
  gemini: { label: 'Google Gemini (free tier)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite', keyUrl: 'https://aistudio.google.com/apikey' },
  groq: { label: 'Groq (free tier)', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { label: 'OpenRouter (free models available)', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', keyUrl: 'https://openrouter.ai/keys' },
  claude: { label: 'Anthropic Claude (paid, best quality + live web search)', baseUrl: '', model: 'claude-sonnet-5-5', keyUrl: 'https://console.anthropic.com' },
  custom: { label: 'Custom OpenAI-compatible URL', baseUrl: '', model: '', keyUrl: '' },
};

function aiPreset() {
  let provider = userKeys().ai_provider;
  if (!provider && allowServerKeys) provider = process.env.ANTHROPIC_API_KEY ? 'claude' : process.env.LLM_BASE_URL ? 'custom' : '';
  const p = AI_PRESETS[provider];
  if (!p) return { provider: null, baseUrl: '', model: '' };
  let baseUrl = p.baseUrl;
  if (provider === 'custom') baseUrl = userKeys().ai_base_url || (allowServerKeys ? process.env.LLM_BASE_URL || '' : '');
  return { provider, baseUrl, model: userKeys().ai_model || (provider === 'custom' && allowServerKeys ? process.env.LLM_MODEL : '') || p.model };
}
export { aiPreset };

export const config = {
  port: Number(process.env.PORT || 5000),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || 'http://localhost:5000').replace(/\/$/, ''),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  appName: process.env.APP_NAME || 'AutoReel Studio',
  allowServerKeys,
  allowCustomAiUrl: bool(process.env.ALLOW_CUSTOM_AI_URL),
  trialDays: Number(process.env.TRIAL_DAYS ?? 7),
  adminEmails: String(process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  cookieSecure: process.env.COOKIE_SECURE ? bool(process.env.COOKIE_SECURE) : /^https:/.test(process.env.PUBLIC_BASE_URL || ''),
  maxJobsPerUser: Number(process.env.MAX_JOBS_PER_USER || 2),
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    plans: { monthly: process.env.RAZORPAY_PLAN_MONTHLY || '', yearly: process.env.RAZORPAY_PLAN_YEARLY || '' },
    totalCount: { monthly: Number(process.env.RAZORPAY_MONTHLY_CYCLES || 60), yearly: Number(process.env.RAZORPAY_YEARLY_CYCLES || 5) },
    get enabled() { return Boolean(this.keyId && this.keySecret && (this.plans.monthly || this.plans.yearly)); },
  },
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'autoreel',
  },
  // ---- Per-customer settings: read from the CURRENT user's saved (encrypted) keys ----
  claude: {
    get apiKey() { return aiPreset().provider === 'claude' ? uk('ai_key', 'ANTHROPIC_API_KEY') : ''; },
    get model() { return uk('ai_model') || process.env.CLAUDE_MODEL || 'claude-sonnet-5-5'; },
    webSearchTool: process.env.CLAUDE_WEB_SEARCH_TOOL || 'web_search_20250305',
    webSearchMaxUses: Number(process.env.CLAUDE_WEB_SEARCH_MAX_USES || 6),
  },
  // OpenAI-compatible AI (Gemini, Groq, OpenRouter, custom) used when the provider isn't Claude
  llm: {
    get baseUrl() { const p = aiPreset(); return p.provider === 'claude' ? '' : p.baseUrl; },
    get apiKey() { return uk('ai_key', 'LLM_API_KEY'); },
    get model() { return aiPreset().model; },
    wikiLang: process.env.RESEARCH_WIKI_LANG || 'en',
    skillChars: process.env.LLM_SKILL_CHARS || 20000,
  },
  tts: {
    get edgeVoice() { return uk('edge_voice') || process.env.EDGE_TTS_VOICE || 'en-IN-NeerjaNeural'; },
  },
  get pexelsKey() { return uk('pexels', 'PEXELS_API_KEY'); },
  get pixabayKey() { return uk('pixabay', 'PIXABAY_API_KEY'); },
  get unsplashKey() { return uk('unsplash', 'UNSPLASH_ACCESS_KEY'); },
  replicate: {
    get token() { return uk('replicate', 'REPLICATE_API_TOKEN'); },
    get model() { return uk('replicate_model') || process.env.REPLICATE_VIDEO_MODEL || 'minimax/video-01'; },
  },
  eleven: {
    get key() { return uk('elevenlabs', 'ELEVENLABS_API_KEY'); },
    get voiceId() { return uk('eleven_voice_id') || process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM'; },
    model: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2',
  },
  cloudflare: {
    get accountId() { return uk('cloudflare_account_id', 'CLOUDFLARE_ACCOUNT_ID'); },
    get token() { return uk('cloudflare_token', 'CLOUDFLARE_API_TOKEN'); },
    imageModel: process.env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell',
  },
  geminiImageModel: process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image',
  hyperframes: {
    renderCmd: process.env.HYPERFRAMES_RENDER_CMD || 'npx -y hyperframes render --output "{out}"',
    lintCmd: process.env.HYPERFRAMES_LINT_CMD || 'npx -y hyperframes lint',
    skillPath: expandHome(process.env.HYPERFRAMES_SKILL_PATH || '~/.claude/skills/hyperframes/SKILL.md'),
  },
  buffer: {
    get key() { return uk('buffer', 'BUFFER_API_KEY'); },
    url: process.env.BUFFER_API_URL || 'https://api.buffer.com',
  },
};

export const FORMATS = {
  vertical: { width: 1080, height: 1920, orientation: 'portrait', label: '9:16 Shorts / Reels / TikTok' },
  horizontal: { width: 1920, height: 1080, orientation: 'landscape', label: '16:9 YouTube' },
  square: { width: 1080, height: 1080, orientation: 'square', label: '1:1 Feed' },
};
