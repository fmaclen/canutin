import type PocketBase from 'pocketbase';
import { ClientResponseError } from 'pocketbase';
import { getContext, setContext } from 'svelte';

import { m } from '$lib/paraglide/messages.js';

export class AuthContext {
	currentUserId: string = $state('');
	isSubmitting: boolean = $state(false);
	error: string | null = $state(null);

	private _pb: PocketBase;

	constructor(pb: PocketBase) {
		this._pb = pb;
		// The SDK's saved session is the only source of truth. It changes on login, logout, renewal, a
		// rejected token, and any of those in another tab.
		pb.authStore.onChange((_token, record) => {
			this.currentUserId = record?.id ?? '';
		}, true);
	}

	async login(email: string, password: string) {
		this.error = null;
		this.isSubmitting = true;
		try {
			await this._pb.collection('users').authWithPassword(email, password);
			return { success: true } as const;
		} catch (e: unknown) {
			// PocketBase answers rejected credentials with a 400 here. Any other status keeps its
			// own message so an outage isn't mislabelled as a bad password.
			this.error =
				e instanceof ClientResponseError && e.status === 400
					? m.auth_login_invalid_credentials()
					: this.getErrorMessage(e, m.auth_login_failed());
			return { success: false, error: this.error } as const;
		} finally {
			this.isSubmitting = false;
		}
	}

	async signup(email: string, password: string, passwordConfirm: string) {
		this.error = null;
		this.isSubmitting = true;
		try {
			await this._pb.collection('users').create({ email, password, passwordConfirm });
			return { success: true } as const;
		} catch (e: unknown) {
			// Sign-ups closed means no create rule on `users`, which PocketBase forbids with a 403.
			// A rejected payload comes back as a 400 and keeps its own field-level message.
			this.error =
				e instanceof ClientResponseError && e.status === 403
					? m.auth_signup_closed()
					: this.getErrorMessage(e, m.auth_signup_failed());
			return { success: false, error: this.error } as const;
		} finally {
			this.isSubmitting = false;
		}
	}

	logout() {
		this.error = null;
		this._pb.authStore.clear();
	}

	private getErrorMessage(error: unknown, fallback: string) {
		return error instanceof Error ? error.message : fallback;
	}
}

const CONTEXT_KEY = 'auth-store';

export function setAuthContext(pb: PocketBase) {
	const store = new AuthContext(pb);
	setContext(CONTEXT_KEY, store);
	return store;
}

export function getAuthContext() {
	const store = getContext<AuthContext>(CONTEXT_KEY);
	if (!store) throw new Error('Auth context not found. Call setAuthContext() first.');
	return store;
}
