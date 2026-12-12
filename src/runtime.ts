// Specified by each signed or browser bundle at compile time.
declare const __OWNVERO_MAC__: boolean;
export const nativeStudio =
  typeof __OWNVERO_MAC__ !== "undefined" && __OWNVERO_MAC__;
