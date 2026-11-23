/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional absolute internal_api origin; default "" = same-origin via the Vite proxy. */
  readonly VITE_INTERNAL_API_BASE?: string;
  /** Optional staff bearer token (minted JWT). Default: backend demo token. Never commit. */
  readonly VITE_INTERNAL_API_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
