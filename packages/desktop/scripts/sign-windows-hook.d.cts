declare function sign(configuration: { path: string; isNest?: boolean }): Promise<void>;

declare namespace sign {
  /**
   * Determine whether a file is a Windows PE (MZ magic number).
   * Returns false only when it was read successfully and confirmed not to be MZ (including short files under 2 bytes);
   * an open/read failure throws, and the caller fails closed (review CR-01).
   */
  function isWindowsPortableExecutable(filePath: string): Promise<boolean>;
}

export = sign;
