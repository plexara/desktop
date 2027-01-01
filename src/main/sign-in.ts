import { createHash, randomBytes } from 'node:crypto';

import { readAnswer } from './answer.ts';
import { isCertificateError } from './check-system.ts';

/** Where the renewal credential of one system is kept. */
interface CredentialSlot {
  get(): string | undefined;
  set(credential: string): Promise<void>;
  delete(): Promise<void>;
}

export interface SignInOptions {
  origin: string;
  /** The name of this computer, for the list of devices in the person's settings. */
  device: string;
  credential: CredentialSlot;
  /** Fetches with the cookies of this system, and keeps the ones it is given. */
  fetch: (address: string, options: RequestInit) => Promise<Response>;
  now?: () => number;
}

/** Only `refused` says something about the sign-in. The others are about the way to the system. */
export type Outcome = 'done' | 'refused' | 'unreachable' | 'insecure';

/** With the wait before the next try, less than the minute in which the last credential still works. */
const patience = 15_000;
const timeToSignIn = 15 * 60_000;

/** The sign-in of this computer at one system. No page, log or error gets what it holds. */
export class SignIn {
  readonly #options: SignInOptions;
  #started: { state: string; verifier: string; until: number } | undefined;
  /** Requests that change the credential run one after the other. */
  #queue: Promise<unknown> = Promise.resolve();
  #renewal: Promise<Outcome> | undefined;

  constructor(options: SignInOptions) {
    this.#options = options;
  }

  get isSignedIn(): boolean {
    return this.#options.credential.get() !== undefined;
  }

  /** Begins a sign-in and gives the address for the browser. The one before it can not end now. */
  start(): string {
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    this.#started = { state, verifier, until: this.#now() + timeToSignIn };
    const query = new URLSearchParams({
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      device: this.#options.device,
    });
    return `${this.#options.origin}/portal/auth/desktop?${query.toString()}`;
  }

  cancel(): void {
    this.#started = undefined;
  }

  /** Whether a link back from the browser belongs to the sign-in that was begun last. */
  expects(state: string): boolean {
    return this.#started?.state === state && this.#now() < this.#started.until;
  }

  /** Ends a sign-in with the code of the link. Only call it for a state that is expected. */
  async finish(code: string): Promise<Outcome> {
    const verifier = this.#started?.verifier;
    this.#started = undefined;
    if (verifier === undefined) return 'refused';
    return this.#inTurn(() => this.#exchange('session', { code, verifier }));
  }

  /** Gets a new cookie. Calls that come while one is running share its answer. */
  renew(): Promise<Outcome> {
    this.#renewal ??= this.#inTurn(async () => {
      const credential = this.#options.credential.get();
      if (credential === undefined) return 'refused';
      const outcome = await this.#exchange('renew', { credential });
      if (outcome === 'refused') await this.#forget();
      return outcome;
    }).finally(() => {
      this.#renewal = undefined;
    });
    return this.#renewal;
  }

  /** Signs this computer out. It is signed out here also when the system cannot be told. */
  async end(): Promise<void> {
    this.cancel();
    await this.#inTurn(async () => {
      const credential = this.#options.credential.get();
      if (credential === undefined) return;
      if (!(await this.#endByCredential(credential))) await this.#endByCookie();
      await this.#forget();
    });
  }

  /**
   * Also when the cookie has ended. Only 204 says that it worked. Anything else can be a server on
   * the way, or a system that is busy.
   */
  async #endByCredential(credential: string): Promise<boolean> {
    try {
      return (await this.#post('end', { credential }, 5000)).status === 204;
    } catch {
      return false;
    }
  }

  async #endByCookie(): Promise<void> {
    const address = `${this.#options.origin}/portal/auth/logout`;
    const options = {
      credentials: 'include',
      redirect: 'error', // where it leads is for a browser
      signal: AbortSignal.timeout(5000),
    } as const;
    await this.#options.fetch(address, options).catch(() => undefined);
  }

  /** Waits for a request that would leave a new credential. */
  async settle(): Promise<void> {
    await this.#queue;
  }

  async #exchange(route: string, body: Record<string, string>): Promise<Outcome> {
    let credential: unknown;
    try {
      const answer = await this.#post(route, body, patience);
      if (answer.status === 401) return 'refused';
      if (!answer.ok) return 'unreachable';
      credential = (await readAnswer(answer))?.['credential'];
    } catch (error) {
      return isCertificateError(error) ? 'insecure' : 'unreachable';
    }
    if (typeof credential !== 'string' || credential === '') return 'unreachable';
    // On a full disk the sign-in lasts until the app ends.
    await this.#options.credential.set(credential).catch(() => undefined);
    return 'done';
  }

  /** In a way that a form on another page cannot. */
  #post(route: string, body: Record<string, string>, wait: number): Promise<Response> {
    return this.#options.fetch(`${this.#options.origin}/portal/auth/desktop/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Plexara-Desktop': '1' },
      body: JSON.stringify(body),
      credentials: 'include',
      redirect: 'error',
      signal: AbortSignal.timeout(wait),
    });
  }

  /** On a full disk it is gone until the next start, where the system refuses it. */
  async #forget(): Promise<void> {
    await this.#options.credential.delete().catch(() => undefined);
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
}
