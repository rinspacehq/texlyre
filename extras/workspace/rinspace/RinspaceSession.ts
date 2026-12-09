// SPDX-License-Identifier: AGPL-3.0-or-later

export interface RinspaceNativeSession {
	status: 'authenticated';
	csrfToken: string;
	user: {
		id: string;
		sessionEpoch: number;
		identityVersion: number;
	};
	currentSession: {
		sid: string;
		version: number;
	};
}

export class RinspaceSignInRequiredError extends Error {
	constructor() {
		super('Rinspace sign-in is required');
	}
}

const refreshKey = 'rinspace-refresh-request-id';
const leaseKey = 'rinspace-refresh-lease';
let inMemoryRefreshId = '';
let inMemoryDeviceId = '';
const sessionFlights = new WeakMap<typeof fetch, Promise<RinspaceNativeSession>>();

function waitForSession(
	promise: Promise<RinspaceNativeSession>,
	signal?: AbortSignal,
): Promise<RinspaceNativeSession> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		promise
			.then(resolve, reject)
			.finally(() => signal.removeEventListener('abort', abort));
	});
}

function storeValue(storage: Storage, key: string, value: string): boolean {
	try {
		storage.setItem(key, value);
		return true;
	} catch {
		// Quota exhaustion must not prevent a cookie-authorized operation. Never
		// evict project data to make room for optional coordination hints.
		return false;
	}
}

function clearRefreshId() {
	localStorage.removeItem(refreshKey);
	sessionStorage.removeItem(refreshKey);
	inMemoryRefreshId = '';
}

interface SessionEnvelope {
	status?: string;
	csrfToken?: string;
}

async function sessionEnvelope(
	fetcher: typeof fetch,
	signal?: AbortSignal,
): Promise<SessionEnvelope> {
	const response = await fetcher('/api/identity/v1/session', {
		credentials: 'include',
		cache: 'no-store',
		headers: { Accept: 'application/json' },
		...(signal ? { signal } : {}),
	});
	if (response.status === 401) throw new RinspaceSignInRequiredError();
	if (!response.ok)
		throw new Error(`Rinspace identity check failed (${response.status})`);
	return response.json();
}

function authenticated(envelope: SessionEnvelope): RinspaceNativeSession {
	if (envelope.status === 'anonymous' || envelope.status === 'revoked')
		throw new RinspaceSignInRequiredError();
	return validateRinspaceSession(envelope as RinspaceNativeSession);
}

async function refreshSession(
	fetcher: typeof fetch,
	signal?: AbortSignal,
): Promise<RinspaceNativeSession> {
	// Share the main site's lock, idempotency key and device identity. Re-read
	// inside the lock so another tab's successful rotation is never replayed.
	const run = async () => {
		signal?.throwIfAborted();
		if (localStorage.getItem('rinspace-logout-pending'))
			throw new RinspaceSignInRequiredError();
		const before = await sessionEnvelope(fetcher);
		signal?.throwIfAborted();
		if (before.status === 'authenticated') {
			const session = authenticated(before);
			clearRefreshId();
			return session;
		}
		if (before.status !== 'restoring' || !before.csrfToken)
			return authenticated(before);
		const requestId =
			localStorage.getItem(refreshKey) ||
			sessionStorage.getItem(refreshKey) ||
			inMemoryRefreshId ||
			`refresh-${crypto.randomUUID()}`;
		inMemoryRefreshId = requestId;
		if (storeValue(localStorage, refreshKey, requestId))
			sessionStorage.removeItem(refreshKey);
		else storeValue(sessionStorage, refreshKey, requestId);
		const deviceId =
			localStorage.getItem('rinspace-device-id') ||
			sessionStorage.getItem('rinspace-device-id-fallback') ||
			inMemoryDeviceId ||
			`browser-${crypto.randomUUID()}`;
		inMemoryDeviceId = deviceId;
		if (!storeValue(localStorage, 'rinspace-device-id', deviceId))
			storeValue(sessionStorage, 'rinspace-device-id-fallback', deviceId);
		const response = await fetcher('/api/identity/v1/session/refresh', {
			method: 'POST',
			credentials: 'include',
			cache: 'no-store',
			signal: AbortSignal.timeout(8000),
			headers: {
				'Content-Type': 'application/json',
				'X-Rinspace-CSRF': before.csrfToken,
				'x-device-id': deviceId,
			},
			body: JSON.stringify({ requestId }),
		});
		if (!response.ok && response.status !== 409)
			throw new Error(`Rinspace session refresh failed (${response.status})`);
		const session = authenticated(await sessionEnvelope(fetcher));
		clearRefreshId();
		return session;
	};
	if (navigator.locks)
		return navigator.locks.request(
			'rinspace-identity-refresh',
			{ mode: 'exclusive', ...(signal ? { signal } : {}) },
			run,
		);
	// Match the host's fallback lease; never rotate while its lease is active.
	const owner = `tab-${crypto.randomUUID()}`;
	const deadline = Date.now() + 12000;
	for (;;) {
		signal?.throwIfAborted();
		let lease: { expiresAt?: number } = {};
		try {
			lease = JSON.parse(localStorage.getItem(leaseKey) || '{}');
		} catch {
			/* expired/invalid lease */
		}
		if (!lease.expiresAt || lease.expiresAt <= Date.now()) break;
		if (Date.now() >= deadline)
			throw new Error('Rinspace session refresh is busy');
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	if (!storeValue(
		localStorage,
		leaseKey,
		JSON.stringify({ owner, expiresAt: Date.now() + 12000 }),
	)) throw new Error('Rinspace session refresh coordination is unavailable: browser storage is full and Web Locks are unsupported');
	try {
		return await run();
	} finally {
		if (localStorage.getItem(leaseKey)?.includes(owner))
			localStorage.removeItem(leaseKey);
	}
}

function requireString(value: unknown, label: string): string {
	if (typeof value !== 'string' || !value.trim()) {
		throw new Error(`${label} is unavailable`);
	}
	return value.trim();
}

export function validateRinspaceSession(
	value: RinspaceNativeSession,
): RinspaceNativeSession {
	if (
		value?.status !== 'authenticated' ||
		!value.user ||
		!value.currentSession ||
		!requireString(value.csrfToken, 'Rinspace session CSRF proof') ||
		!requireString(value.user.id, 'Current Rinspace identity') ||
		!requireString(value.currentSession.sid, 'Current Rinspace session') ||
		!Number.isSafeInteger(value.user.sessionEpoch) ||
		!Number.isSafeInteger(value.user.identityVersion) ||
		!Number.isSafeInteger(value.currentSession.version)
	) {
		throw new Error('Current Rinspace identity is invalid');
	}
	return value;
}

async function loadRinspaceSessionNetwork(
	fetcher: typeof fetch,
): Promise<RinspaceNativeSession> {
	if (localStorage.getItem('rinspace-logout-pending'))
		throw new RinspaceSignInRequiredError();
	const envelope = await sessionEnvelope(fetcher);
	const pendingRefresh =
		localStorage.getItem(refreshKey) || sessionStorage.getItem(refreshKey) || inMemoryRefreshId;
	if (
		envelope.status !== 'restoring' &&
		!(envelope.status === 'authenticated' && pendingRefresh)
	)
		return authenticated(envelope);
	// Once rotation starts, let its bounded request complete; an aborted caller
	// must not interrupt credential rotation or discard its idempotency proof.
	return refreshSession(fetcher);
}

export function loadRinspaceSession(
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<RinspaceNativeSession> {
	let pending = sessionFlights.get(fetcher);
	if (!pending) {
		pending = loadRinspaceSessionNetwork(fetcher).finally(() => {
			if (sessionFlights.get(fetcher) === pending) sessionFlights.delete(fetcher);
		});
		sessionFlights.set(fetcher, pending);
	}
	return waitForSession(pending, signal);
}

export async function ensureRinspaceGitSession(
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
	expectedSession?: RinspaceNativeSession,
): Promise<RinspaceNativeSession> {
	let session = await loadRinspaceSession(fetcher, signal);
	if (expectedSession) assertSameSession(expectedSession, session);
	const bind = () => fetcher('/api/gitea/sso', {
		method: 'POST',
		credentials: 'include',
		cache: 'no-store',
		headers: { 'X-Rinspace-CSRF': session.csrfToken },
		...(signal ? { signal } : {}),
	});
	let response = await bind();
	if (response.status === 401) {
		// Access can expire after the Native check but before SSO reaches the
		// server. Only retry an explicitly rejected binding, after normal Native
		// restoration and an authority check. Never replay uncertain SSO or Git
		// writes, or carry this operation into a replacement login.
		const recovered = await loadRinspaceSession(fetcher, signal);
		assertSameSession(session, recovered);
		signal?.throwIfAborted();
		session = recovered;
		response = await bind();
	}
	if (!response.ok) {
		if (response.status === 401)
			throw new Error('Rinspace sign-in is required');
		throw new Error(`Gitea session binding failed (${response.status})`);
	}
	// Native SSO binds the identity, but Gitea's web session cookie is only
	// established under /repos/. Do this safe GET before the first Smart HTTP
	// advertisement, not by retrying a potentially accepted receive-pack POST.
	const bootstrapOptions: RequestInit = {
		credentials: 'include',
		cache: 'no-store',
		...(signal ? { signal } : {}),
	};
	let bootstrap = await fetcher('/repos/', bootstrapOptions);
	if (bootstrap.status === 401) {
		// Gitea can issue/regenerate its HttpOnly session cookie while rejecting
		// the first request through the Native credential gate. Complete that
		// cookie round trip once, using only a safe GET. Never retry Git writes.
		bootstrap = await fetcher('/repos/', bootstrapOptions);
	}
	if (!bootstrap.ok)
		throw new Error(
			`Gitea web session initialization failed (${bootstrap.status})`,
		);
	return session;
}

function assertSameSession(expected: RinspaceNativeSession, current: RinspaceNativeSession): void {
	if (
		current.user.id !== expected.user.id ||
		current.user.sessionEpoch !== expected.user.sessionEpoch ||
		current.user.identityVersion !== expected.user.identityVersion ||
		current.currentSession.sid !== expected.currentSession.sid
	) throw new Error('Rinspace account changed. Reopen project management for the current account.');
}
