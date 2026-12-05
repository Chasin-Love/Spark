// The file header passes the server-side type check while the body is deliberately corrupted, verifying a browser decode failure rather than a download failure.
export const marketingTouchDecodeAssets = {
  brokenPng: {
    path: "/marketing-assets/broken-decode.png",
    bytes: Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("E2E broken PNG")]),
    type: "image/png",
  },
  brokenMp4: {
    path: "/marketing-assets/broken-decode.mp4",
    bytes: Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex"),
    type: "video/mp4",
  },
};
