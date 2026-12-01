// Offline route admission policy; never opens a socket or provisions a relay.
export function routeOption({directReady,privateOnly,relayAllocated,relayRemainingBytes,
  wssRemainingBytes,estimatedRelayBytes,estimatedWssBytes}){
  function budget(x){return Number.isSafeInteger(x)&&x>=0;}
  const r=budget(relayRemainingBytes)&&budget(estimatedRelayBytes)&&estimatedRelayBytes<=relayRemainingBytes;
  const w=budget(wssRemainingBytes)&&budget(estimatedWssBytes)&&estimatedWssBytes<=wssRemainingBytes;
  if(directReady&&!privateOnly)return 'direct-rtc';
  if(relayAllocated&&r)return 'continue-turn';
  if(w)return 'private-authoritative-wss';
  if(r)return 'allocate-turn-within-budget';
  return 'hold-new-seats';
}
