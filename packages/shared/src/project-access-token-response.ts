import { z } from "zod";

/** The success envelope code shared by BigModel/Z.AI management and PAT issuance; it does not loosen Token content validation. */
export const projectTokenSuccessCodeSchema = z.union([
  z.literal(200),
  z.literal(0),
  z.literal("200"),
  z.literal("0"),
]);
