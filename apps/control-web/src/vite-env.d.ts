declare module "*.css";

interface ImportMetaEnv {
  readonly VITE_PAI_WORKER_REF?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
