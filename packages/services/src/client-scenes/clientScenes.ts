import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface ClientSceneResponseBody<T> {
  code: number;
  msg: string;
  data: T;
}

export interface ClientSceneConfig {
  namespace: string;
  scene: string;
  options: Record<string, ClientSceneOption>;
  created_at?: number;
  updated_at?: number;
}

export interface ClientSceneOption {
  id: string;
  type: string;
  /** Option title i18n. */
  contents: Record<string, string>;
  /** Prompt i18n. */
  prompts?: Record<string, string>;
  /** The options shown when there is no filter. */
  items?: ClientSceneItem[];
  /** Which option.type it is filtered by. */
  refer?: string;
  /** The mapping from other options' itemId to the filtered options. */
  cascades?: Record<string, ClientSceneItem[]>;
  /** Prompt template i18n. */
  templates?: Record<string, string>;
}

export interface ClientSceneItem {
  id: string;
  type: string;
  /** Option title i18n. */
  contents: Record<string, string>;
  /** Option description i18n. */
  descs?: Record<string, string>;
  /** Option label i18n. */
  labels: Record<string, string>;
  /** The trigger event after a conversation completes. */
  on_finish?: string | null;
  /** Lucide canonical icon name (kebab-case). */
  img?: string | null;
  /** Field kept for compatibility; the current home page and Automations icons do not consume it. */
  imgs?: {
    cn?: string;
    en?: string;
  };
  share_urls?: Record<string, string>;
  defaults?: Record<string, string[]>;
}

export type ClientScenesResponse = ClientSceneResponseBody<ClientSceneConfig[]>;

export interface IClientScenesService {
  list(): Promise<ClientScenesResponse>;
}

export const IClientScenesService = createServiceDescriptor<IClientScenesService>(
  ServiceChannels.ClientScenes,
);
