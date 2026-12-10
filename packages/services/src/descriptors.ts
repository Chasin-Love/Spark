/**
 * ServiceDescriptor: identifies a service by channel name and associates types via generics.
 *
 * Using TypeScript's allowance of same-named interface + const (type and value live in different namespaces),
 * callers use one name for both the service type and the runtime descriptor.
 */

export interface ServiceDescriptor<T> {
  readonly channelName: string;
  /** Phantom type: used only for type inference, does not exist at runtime */
  readonly _brand?: T;
}

export function createServiceDescriptor<T>(channelName: string): ServiceDescriptor<T> {
  return { channelName };
}
