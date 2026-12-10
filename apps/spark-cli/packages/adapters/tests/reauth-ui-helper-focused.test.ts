import {it,expect} from 'vitest';
import {requestOAuthReauthentication,applyCachedOAuthSessionRestoreResult} from '../../../../../packages/ui/src/root/oauthCachedSessionRestore.ts';
import {shouldApplyOAuthPollingFailure} from '../../../../../packages/ui/src/root/oauthLoginAttemptGuard.ts';
const copy={title:'Synthetic expired',description:'Synthetic',actionLabel:'Sign in'} as any;
function fixture(){const events:string[]=[];return {events,params:{setUser:(x:any)=>events.push(x?'user':'cleared'),requestAlert:async()=>{events.push('prompt');return true},onReauthenticationRequired:()=>events.push('login'),copy}};}
it('expired session clears user before prompt and opens login after it',async()=>{const f=fixture();await requestOAuthReauthentication(f.params);expect(f.events).toEqual(['cleared','prompt','login']);});
it('new login before old expiry prompt suppresses the old event',async()=>{const f=fixture();await requestOAuthReauthentication({...f.params,shouldReauthenticate:async()=>false});expect(f.events).toEqual([]);});
it('new login while prompt is open prevents reopening login page',async()=>{const f=fixture();let checks=0;await requestOAuthReauthentication({...f.params,shouldReauthenticate:async()=>++checks===1});expect(f.events).toEqual(['cleared','prompt']);});
it('authenticated cached state restores user without expiry prompt',async()=>{const f=fixture();expect(await applyCachedOAuthSessionRestoreResult({...f.params,result:{status:'authenticated',userInfo:{id:'synthetic',username:'fixture',displayName:'Fixture'}}})).toBe(true);expect(f.events).toEqual(['user']);});
it('signed out cached state does not produce expiry prompt',async()=>{const f=fixture();expect(await applyCachedOAuthSessionRestoreResult({...f.params,result:{status:'signed-out'}})).toBe(false);expect(f.events).toEqual([]);});
it('expired cached state uses same guarded direct-login path',async()=>{const f=fixture();expect(await applyCachedOAuthSessionRestoreResult({...f.params,result:{status:'reauthentication-required',reason:'jwt-expired'}})).toBe(false);expect(f.events).toEqual(['cleared','prompt','login']);});
it.each([[false,false,true],[true,false,false],[false,true,false],[true,true,false]])('late polling failure gate %s/%s', (s,p,e)=>{expect(shouldApplyOAuthPollingFailure(s,p)).toBe(e)});
