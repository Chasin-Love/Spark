# Conversation materialization

This module generates a transmittable view from the existing ProductProjection, and performs batch hydration on the unpublished candidate projection. It owns no session, subscription, accepted queue, delta log or clock, and does no IO.

- The publisher keeps the only projection reference, the subscription registry, the retained log, the frame reservation and the backpressure watermark.
- The wire snapshot, the rows/range and the plans read the same projection snapshot; row filtering, tail window and cursor semantics keep the original contract.
- admission measurement constructs a temporary candidate QueueItem, only returns the byte count, and does not admit the input.
- hydration may only modify the unpublished candidate explicitly passed in by the caller. Returning a byte count means it can be committed; returning null means the candidate must be discarded and rebuilt along the original strict replay path.
- The 16 MiB cap, the terminal reserve, the batch actions reservation and the real UTF-8 measurement stay unchanged.
- The public class, import paths and exported functions of the publisher stay compatible; this module produces no new runtime state owner.
