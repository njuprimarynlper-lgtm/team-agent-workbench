import { z } from 'zod';
import { WeLinkAuth } from '../core/welink-auth';
import type { Workbench } from '../core/workbench';
import type { WeLinkAuthState } from '../shared/welink';

const inputSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-[1-5])?$/i),
  flowId: z.uuid(),
});
type Scope = Pick<Workbench, 'accountEpoch' | 'welinkSession'>;
type Auth = Pick<WeLinkAuth, 'check' | 'start' | 'status' | 'cancel' | 'restart'>;
type Flow = { id: string; flowId: string; workbench: Scope; epoch: number; context: object; needsLogin?: boolean };
const cancelled: WeLinkAuthState = { state: 'cancelled' };
const occupied: WeLinkAuthState = { state: 'error', reason: 'busy' };

function inProgress(value: WeLinkAuthState) {
  return value.state === 'starting' || value.state === 'qr' || value.state === 'verifying';
}

/** The CLI has one local credential store. Keep its live QR scoped to one picker. */
export class WeLinkAuthActions {
  private readonly flows = new WeakMap<object, Flow>();
  private active?: Flow;

  constructor(private readonly auth: Auth = new WeLinkAuth()) {}

  release(owner: object) {
    const flow = this.flows.get(owner);
    this.flows.delete(owner);
    if (flow && this.active === flow) {
      this.active = undefined;
      this.auth.cancel();
    }
  }

  async handle(action: string, raw: unknown, owner: object, workbench: Scope, context: object): Promise<WeLinkAuthState> {
    const { id, flowId } = inputSchema.parse(raw);
    let flow = this.flows.get(owner);
    let ownsFlow = flow?.id === id && flow.flowId === flowId;
    if (action === 'welink.auth.cancel') {
      if (ownsFlow) this.release(owner);
      return cancelled;
    }
    if (!ownsFlow && action !== 'welink.auth.check') return cancelled;
    if (flow && (flow.workbench !== workbench || flow.context !== context || flow.epoch !== workbench.accountEpoch)) {
      this.release(owner);
      flow = undefined;
      ownsFlow = false;
    }
    try { workbench.welinkSession(id); }
    catch (error) { if (ownsFlow) this.release(owner); throw error; }

    if (action === 'welink.auth.check') {
      if (!flow || !ownsFlow) {
        this.release(owner);
        flow = { id, flowId, workbench, epoch: workbench.accountEpoch, context };
        this.flows.set(owner, flow);
      }
      if (this.active && this.active !== flow && inProgress(this.auth.status())) return occupied;
      const result = await this.auth.check();
      if (this.flows.get(owner) !== flow || flow.epoch !== workbench.accountEpoch) return cancelled;
      try { workbench.welinkSession(id); }
      catch (error) { this.release(owner); throw error; }
      // A different window may have started a login while this check was running.
      if (this.active && this.active !== flow && inProgress(result)) return occupied;
      flow.needsLogin = result.state === 'login-required';
      return result;
    }
    if (!flow || !ownsFlow) return cancelled;
    if (action === 'welink.auth.poll') return this.active === flow ? this.auth.status() : cancelled;
    if (action === 'welink.auth.start' || action === 'welink.auth.refresh') {
      if (this.active && this.active !== flow && inProgress(this.auth.status())) return occupied;
      if (this.active !== flow && (!flow.needsLogin || action === 'welink.auth.refresh')) return cancelled;
      if (this.active === flow && !flow.needsLogin && this.auth.status().state === 'authenticated') return { state: 'authenticated' };
      this.active = flow;
      flow.needsLogin = false;
      return action === 'welink.auth.refresh' ? this.auth.restart() : this.auth.start();
    }
    throw new Error('此 WeLink 登录操作不可用');
  }
}
