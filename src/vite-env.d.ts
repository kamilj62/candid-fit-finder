/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** Public account creation is disabled unless this is explicitly false. */
  readonly VITE_PRIVATE_BETA?: string;
  /** UI hint only; server-side CFF_ZERO_COST_MODE is authoritative. */
  readonly VITE_ZERO_COST_BETA_MODE?: string;
}

declare const __CFF_AI_PROVIDER__: "ollama" | "anthropic";
declare const __CFF_AI_PARSER_CONFIG_REVISION__: string;
