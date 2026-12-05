// Remote images in Markdown can leak data through the URL and the request itself.
// They wait for a click. Local, data and blob sources are not remote.
export function isRemoteImageSrc(src: string): boolean {
  return /^(https?:)?\/\//i.test(src.trim());
}
