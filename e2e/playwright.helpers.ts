import { expect, Locator, Page } from '@playwright/test';
import { addDays, setHours, startOfMonth, subMonths } from 'date-fns';

import { DEFAULT_PASSWORD } from './pocketbase.helpers';

export async function getRowIndex(rows: Locator, name: string) {
	return rows.evaluateAll((els, n) => els.findIndex((el) => el.textContent?.includes(n)), name);
}

export function formatDateForInput(date: Date) {
	return date.toISOString().slice(0, 10);
}

export function isoMidOfMonthMonthsAgo(monthsAgo: number) {
	// NOTE: 15th at local noon for stable month inclusion across timezones/DST
	const targetMonthStart = subMonths(startOfMonth(new Date()), monthsAgo);
	return setHours(addDays(targetMonthStart, 14), 12).toISOString();
}

export async function dragChart(
	page: Page,
	chart: Locator,
	startRatio: number,
	endRatio: number,
	yRatio: number,
	inset: number
) {
	const box = await chart.boundingBox();
	if (!box) throw new Error('Chart has no bounding box');
	const width = box.width - inset * 2;
	const y = box.y + box.height * yRatio;
	await page.mouse.move(box.x + inset + width * startRatio, y);
	await page.mouse.down();
	await page.mouse.move(box.x + inset + width * endRatio, y, { steps: 5 });
}

export async function signIn(page: Page, email: string) {
	await page.getByLabel('Email').fill(email);
	await page.getByLabel('Password', { exact: true }).fill(DEFAULT_PASSWORD);
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();
}

export async function logOut(page: Page) {
	const logoutButton = page.getByRole('button', { name: 'Log out' });
	if (!(await logoutButton.isVisible())) {
		await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
		await expect(logoutButton).toBeVisible();
	}
	await logoutButton.click();
}

// The SDK renews a session from a timer set for just before it expires, 14 days away. Keep that
// callback instead of waiting for it, so a test can renew at the moment it needs to.
export async function captureRenewalTimer(page: Page) {
	await page.addInitScript(() => {
		const nativeSetTimeout = window.setTimeout;
		window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
			if (!delay || delay < 24 * 60 * 60 * 1000) return nativeSetTimeout(handler, delay, ...args);
			Object.assign(window, { __renewSession: handler });
			return 0;
		}) as typeof window.setTimeout;
	});
}

export async function renewSession(page: Page) {
	await page.evaluate(() => (window as unknown as { __renewSession: () => void }).__renewSession());
}

// Keeps the SDK's EventSources reachable, so a test can report a dropped connection on them
export async function trackRealtimeSources(page: Page) {
	await page.addInitScript(() => {
		const NativeEventSource = window.EventSource;
		const sources: EventSource[] = [];
		Object.assign(window, { __realtimeSources: sources });
		window.EventSource = class extends NativeEventSource {
			constructor(url: string | URL, init?: EventSourceInit) {
				super(url, init);
				sources.push(this);
			}
		};
	});
}

export async function dropRealtime(page: Page) {
	await page.evaluate(() => {
		const sources = (window as unknown as { __realtimeSources: EventSource[] }).__realtimeSources;
		for (const source of sources) source.dispatchEvent(new Event('error'));
	});
}

export function waitForSubscription(page: Page, topic: string) {
	return page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/realtime' &&
			(response.request().postData() ?? '').includes(topic)
	);
}

// Label → route map used by goToPageViaSidebar. Keep in sync with app-sidebar.svelte,
// nav-user.svelte, and settings/+layout.svelte (Imports and AI agents live in the settings SubNav).
const SIDEBAR_ROUTES: Record<string, string> = {
	Accounts: '/accounts',
	Currencies: '/currencies',
	Assets: '/assets',
	Portfolio: '/portfolio',
	Securities: '/securities',
	Trades: '/trades',
	Transactions: '/transactions',
	'Balance sheet': '/balance-sheet',
	'Big picture': '/big-picture',
	Trends: '/trends',
	Imports: '/settings/imports',
	'AI agents': '/settings/agents',
	Settings: '/settings'
};

// The period picker lists its presets as buttons beside the calendar on wider screens and as the
// options of a select on phones, where "Custom range" opens the calendar in a sheet instead.
export function periodOption(page: Page, name: string) {
	return page
		.getByRole('option', { name, exact: true })
		.or(page.getByRole('button', { name, exact: true }));
}

export async function goToPageViaSidebar(page: Page, label: string) {
	// Navigates directly instead of clicking the sidebar link. The mobile sidebar
	// is a Sheet that animates in — clicking a link mid-animation detaches the
	// element and flakes on CI. Tests here use this as a nav primitive, not to
	// verify the sidebar UI itself.
	const route = SIDEBAR_ROUTES[label];
	if (!route) {
		throw new Error(`No route mapped for sidebar label: ${label}`);
	}
	await page.goto(route);
}

// Sidebar label → header add-link text. The Accounts/Assets/etc. index pages each
// render a single "Add …" action link in their page header. Keep in sync with the
// `{#snippet actions()}` blocks in the corresponding index +page.svelte files.
const ADD_LINK_LABELS: Record<string, string> = {
	Transactions: 'Add transaction',
	Trades: 'Add trade',
	Securities: 'Add security',
	Currencies: 'Add currency'
};

export async function goToRecordDetail(page: Page, sidebarLabel: string, recordName: string) {
	await goToPageViaSidebar(page, sidebarLabel);
	const allTab = page.getByRole('tab', { name: 'All' });
	const recordLink = page.getByRole('link', { name: recordName });
	// Accounts and Assets default to a filtered subset (open / owned), so a seeded
	// record can start hidden behind a tab. Wait until the index has loaded — either
	// the record link is already showing, or the filter tabs have rendered — then
	// switch to "All" when tabs exist so the row is present before clicking it.
	// Indexes without filter tabs skip the reveal entirely.
	await expect(allTab.or(recordLink).first()).toBeVisible();
	if (await allTab.isVisible()) {
		await allTab.click();
	}
	await recordLink.click();
}

export async function goToEditTab(page: Page) {
	// Detail pages expose Overview/Edit as a SubNav of links; exact match keeps this
	// from catching the batch editor's "Edit N transactions" link on index pages.
	await page.getByRole('link', { name: 'Edit', exact: true }).click();
	// Wait for the edit route to actually be reached. The overview and edit views share
	// accessible names ("Market value" is both a KeyValue region and a form input), so a
	// caller that queries immediately after a click that never navigated locks onto the
	// overview element and times out with a misleading error.
	await page.waitForURL(/\/edit(\?|$)/);
}

// Phones collect the page header's action links behind a "Page actions" menu (see page.svelte),
// so open it before reaching for one; wider viewports show them inline. Below 768px is the
// `md` breakpoint the app switches at.
export async function openPageActions(page: Page) {
	if ((page.viewportSize()?.width ?? 0) >= 768) return;
	await page.getByRole('button', { name: 'Page actions' }).click();
}

export async function goToAddPage(page: Page, sidebarLabel: string) {
	await goToPageViaSidebar(page, sidebarLabel);
	const label = ADD_LINK_LABELS[sidebarLabel];
	if (!label) {
		throw new Error(`No add-link label mapped for sidebar label: ${sidebarLabel}`);
	}
	await openPageActions(page);
	await page.getByRole('link', { name: label, exact: true }).click();
}
