import type { OutputStyle, OutputStyleConfig } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface IOutputStyleService {
  /**
   * Loads all available output styles
   */
  listStyles(): Promise<{ styles: OutputStyle[] }>;

  /**
   * Adds a new output style
   */
  addStyle(params: { config: OutputStyleConfig }): Promise<void>;

  /**
   * Updates an existing output style
   */
  updateStyle(params: { id: string; config: OutputStyleConfig }): Promise<void>;

  /**
   * Deletes an output style
   */
  deleteStyle(params: { id: string }): Promise<void>;

  /**
   * Gets the user's output styles directory path
   */
  getUserStylesDirectory(): Promise<{ path: string }>;

  /**
   * Sets the currently active output style
   */
  setActiveStyle(params: { styleId: string }): Promise<void>;

  /**
   * Gets the currently active output style
   */
  getActiveStyle(): Promise<{ styleId: string | null }>;
}

export const IOutputStyleService = createServiceDescriptor<IOutputStyleService>(
  ServiceChannels.OutputStyle,
);
