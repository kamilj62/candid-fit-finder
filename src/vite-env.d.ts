/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

declare const __CFF_AI_PROVIDER__: "ollama" | "anthropic";
declare const __CFF_AI_PARSER_CONFIG_REVISION__: string;
