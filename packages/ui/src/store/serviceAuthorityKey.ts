const serviceAuthorityIds = new WeakMap<object, number>();
let nextServiceAuthorityId = 1;

// Bug reason: the same path/identity can exist in both the Controller and multiple Sources; bucketing by path only would let
// an in-flight Promise be reused across RPC authorities. The service instance is the smallest stable authority boundary within the renderer.
export function getServiceAuthorityId(service: object): number {
  const existing = serviceAuthorityIds.get(service);
  if (existing !== undefined) return existing;
  const created = nextServiceAuthorityId++;
  serviceAuthorityIds.set(service, created);
  return created;
}
