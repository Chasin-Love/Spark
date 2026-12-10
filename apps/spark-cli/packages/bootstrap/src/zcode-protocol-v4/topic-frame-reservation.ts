import type { TopicFrameDeliveryKind } from "@spark/shared/zcode-protocol-v4";

/** The two-phase commit handle of the publisher watermark. */
export interface TopicFrameReservation<F> {
  /** Assigned authoritatively by publisher admission; physical shards and consumers must not guess by time order. */
  readonly deliveryKind: TopicFrameDeliveryKind;
  readonly logicalFrameId: string;
  /** Monotonically increasing within one subscription; used to reject PersistentProtocol old-frame replay. */
  readonly logicalFrameOrdinal: number;
  readonly frame: F;
  /** Advances the watermark only while the current subscription generation is still valid. */
  commit(): boolean;
}
