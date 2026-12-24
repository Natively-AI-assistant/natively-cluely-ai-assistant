// electron/services/ReviewService.ts
// Desktop-side review prompt orchestration.
//
// Responsibilities:
//   * Decide WHEN to surface the review modal (eligibility gating).
//   * Track session starts + cumulative usage time so the backend ledger is
//     up to date (the modal reads prompt-state directly from the backend).
//   * Provide the actual API call functions the React modal invokes.
//
// Storage:
//   * Local prompt-state cache in userData/review-state.json (small, easy to
//     debug). The backend is the source of truth for cross-install dedupe;
//     this file just keeps the renderer cheap (no extra round trip on every
//     launch).
//   * API keys are NOT stored here — review submissions use x-natively-key
//     transparently via the request handler.

import { app } from "electron"
import fs from "fs"
import path from "path"
import { loadNativeModule } from "../audio/nativeModuleLoader"
import { nativelyApiBase } from "./nativelyApiBase"
import { nativelyIdentityHeaders } from "./nativelyIdentity"
import { noteNoticesVersion } from "./notices/noticeHooks"

const NATIVELY_API_URL = nativelyApiBase()
const REVIEW_STATE_FILE = "review-state.json"

// Pure eligibility logic is in ReviewPromptLogic.ts (testable without Electron),
// which also OWNS the thresholds. This file previously redeclared all four as
// private copies; three were never read, and the fourth silently duplicated the
// redisplay delay used to stamp next_eligible_at. Import instead, so a change
// to the policy cannot leave this file writing cooldowns on the old schedule.
import { shouldShowPromptLocal, REVIEW_PROMPT_CONSTANTS, resolveReviewIdentityKind } from "./ReviewPromptLogic"
import type { ReviewIdentityKind } from "./ReviewPromptLogic"
import { normalizeContactEmail } from "../../src/lib/reviewContactEmail.mjs"
import { throughLockSync } from "./outputs/atomicFile"
export { shouldShowPromptLocal }

const { PROMPT_REDISPLAY_DELAY_MS } = REVIEW_PROMPT_CONSTANTS

export interface ReviewPromptLocalState {
    has_reviewed: boolean
    dismissed_count: number
    dont_show_again: boolean
    last_prompted_at: string | null
    last_dismissed_at: string | null
    next_eligible_at: string | null
    session_count: number
    total_usage_ms: number
}

export interface ReviewSessionEndResult {
    session_count: number
    total_usage_ms: number
    usage_ms: number
    counted: boolean
}

const DEFAULT_STATE: ReviewPromptLocalState = {
    has_reviewed: false,
    dismissed_count: 0,
    dont_show_again: false,
    last_prompted_at: null,
    last_dismissed_at: null,
    next_eligible_at: null,
    session_count: 0,
    total_usage_ms: 0,
}

export class ReviewService {
    private static instance: ReviewService | null = null
    private state: ReviewPromptLocalState = { ...DEFAULT_STATE }
    private statePath: string
    private writeTimer: NodeJS.Timeout | null = null
    private sessionStartTime: number | null = null

    /** Wait before the one automatic retry of a request that never reached the server. */
    static NETWORK_RETRY_MS = 1500

    /**
     * One quiet retry when the request never got a reply (offline blip, DNS,
     * connection reset). A timeout is not retried: the user already waited.
     */
    private async fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
        // Each answer passes the server's notice set version (x-natively-notices)
        // on to server notices. The fetch calls stay plain fetch(url, ...) so the
        // identity-header contract scan still sees where the headers go.
        try {
            return noteNoticesVersion(await fetch(url, init))
        } catch (err: any) {
            if (err?.name === "TimeoutError" || err?.name === "AbortError") throw err
            await new Promise((resolve) => setTimeout(resolve, ReviewService.NETWORK_RETRY_MS))
            return noteNoticesVersion(await fetch(url, init))
        }
    }

    private constructor() {
        this.statePath = path.join(app.getPath("userData"), REVIEW_STATE_FILE)
        this.loadFromDisk()
    }

    static getInstance(): ReviewService {
        if (!ReviewService.instance) ReviewService.instance = new ReviewService()
        return ReviewService.instance
    }

    // ── persistence ───────────────────────────────────────────────────────

    private loadFromDisk() {
        try {
            if (fs.existsSync(this.statePath)) {
                const raw = throughLockSync(() => fs.readFileSync(this.statePath, "utf8"))
                const parsed = JSON.parse(raw)
                if (parsed && typeof parsed === "object") {
                    this.state = { ...DEFAULT_STATE, ...parsed }
                }
            }
        } catch (err) {
            // Corrupt state file → reset to defaults; do NOT crash the app over
            // a review-prompt ledger.
            console.warn("[ReviewService] Could not load review-state.json:", (err as Error)?.message)
            this.state = { ...DEFAULT_STATE }
        }
    }

    private scheduleWrite() {
        if (this.writeTimer) return
        this.writeTimer = setTimeout(() => {
            this.writeTimer = null
            this.commitNow()
        }, 250)
    }

    /** Single-sourced atomic write. Used by both the debounced scheduleWrite
     *  tail AND by flush() / beforeQuit() to defeat the 250ms debounce window. */
    private commitNow() {
        try {
            const tmp = this.statePath + ".tmp"
            fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8")
            throughLockSync(() => fs.renameSync(tmp, this.statePath))
        } catch (err) {
            console.warn("[ReviewService] Could not persist review-state.json:", (err as Error)?.message)
        }
    }

    // ── session + usage tracking ──────────────────────────────────────────

    /** Call when a meaningful user session starts (app open / overlay start). */
    recordSessionStart() {
        // Idempotent: a renderer reload or accidental duplicate IPC should not
        // shorten the active session by resetting the start timestamp.
        if (this.sessionStartTime == null) this.sessionStartTime = Date.now()
    }

    /** Call when the session ends. Adds elapsed ms to total_usage_ms and
     *  bumps session_count by 1. Returns the new totals so callers can sync
     *  to the backend if they wish. No-op (returns current totals) when
     *  recordSessionStart was never called or elapsed is 0 — prevents the
     *  double-call / no-call-starts case from bumping session_count and
     *  flooding the backend with zero-usage reports. */
    recordSessionEnd(): ReviewSessionEndResult {
        const now = Date.now()
        if (this.sessionStartTime == null) {
            return {
                session_count: this.state.session_count,
                total_usage_ms: this.state.total_usage_ms,
                usage_ms: 0,
                counted: false,
            }
        }
        const elapsed = Math.max(0, Math.min(now - this.sessionStartTime, 6 * 60 * 60 * 1000))
        this.state.total_usage_ms += elapsed
        this.state.session_count += 1
        this.sessionStartTime = null
        this.scheduleWrite()
        return {
            session_count: this.state.session_count,
            total_usage_ms: this.state.total_usage_ms,
            usage_ms: elapsed,
            counted: true,
        }
    }

    /** Force-flush any pending writes. Call on app quit. */
    flush() {
        if (this.writeTimer) {
            clearTimeout(this.writeTimer)
            this.writeTimer = null
        }
        this.commitNow()
    }

    /** App-quit convenience: closes the current session and flushes state.
     *  Idempotent — safe to call alongside flush() or in addition to the
     *  beforeunload-renderer path. */
    beforeQuit(): ReviewSessionEndResult {
        const result = this.recordSessionEnd()
        this.flush()
        return result
    }

    // ── prompt gating (local decision, used as a UX pre-check before the
    //    network round trip; the backend is authoritative). ───────────────

    shouldShowPrompt(): { eligible: boolean; reason: string } {
        return shouldShowPromptLocal(this.state)
    }

    markShown() {
        this.state.last_prompted_at = new Date().toISOString()
        this.scheduleWrite()
    }

    markDismissLater() {
        // CRITICAL FIX (audit HIGH #4): bump last_dismissed_at (separately from
        // last_prompted_at) so the 7-day redisplay window is anchored to the
        // last dismissal, not the last prompt-display.
        const now = new Date().toISOString()
        this.state.dismissed_count += 1
        this.state.last_dismissed_at = now
        this.state.next_eligible_at = new Date(Date.now() + PROMPT_REDISPLAY_DELAY_MS).toISOString()
        this.scheduleWrite()
    }

    markDontShowAgain() {
        const now = new Date().toISOString()
        this.state.dismissed_count += 1
        this.state.dont_show_again = true
        this.state.last_dismissed_at = now
        this.state.next_eligible_at = null
        this.scheduleWrite()
    }

    markReviewed(reviewId: string) {
        this.state.has_reviewed = true
        this.state.dont_show_again = true
        this.state.last_prompted_at = new Date().toISOString()
        this.state.next_eligible_at = null
        this.scheduleWrite()
    }

    /** Local state snapshot for the renderer. The renderer may choose to
     *  cross-check with the backend endpoint for cross-install dedupe. */
    getLocalState(): ReviewPromptLocalState {
        return { ...this.state }
    }

    /** Sync the local ledger with the server's view of the world. Useful
     *  on app launch so a "Don't show again" from another install sticks. */
    async syncWithBackend(apiKey: string | null, hardwareId: string | null): Promise<void> {
        try {
            const headers: Record<string, string> = nativelyIdentityHeaders()
            if (apiKey) headers["x-natively-key"] = apiKey
            const params = new URLSearchParams()
            if (hardwareId) params.set("hwid", hardwareId)
            const url = `${NATIVELY_API_URL}/api/reviews/prompt-state?${params}`
            const res = noteNoticesVersion(await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(8000) }))
            if (!res.ok) return
            const data = await res.json()
            if (!data?.state) return
            const remote = data.state
            // CRITICAL FIX (audit HIGH #7): when the backend reports MORE
            // restrictive dismissal state than local, mirror everything —
            // not just the boolean flags. Without this, a user who dismissed
            // on another install (via a shared HWID) would be re-prompted
            // here because local `last_dismissed_at` was null.
            const remoteDismissedAtMs = remote.last_dismissed_at ? new Date(remote.last_dismissed_at).getTime() : 0
            const localDismissedAtMs = this.state.last_dismissed_at ? new Date(this.state.last_dismissed_at).getTime() : 0
            const remoteHasNewerDismissal = !!remoteDismissedAtMs && remoteDismissedAtMs > localDismissedAtMs
            if (remote.has_reviewed || remote.dont_show_again || (remote.dismissed_count || 0) > (this.state.dismissed_count || 0) || remoteHasNewerDismissal) {
                this.state.has_reviewed = !!remote.has_reviewed
                this.state.dont_show_again = !!remote.dont_show_again
                this.state.dismissed_count = Math.max(this.state.dismissed_count, remote.dismissed_count || 0)
                this.state.next_eligible_at = remote.next_eligible_at
                // Mirror the MOST RECENT dismissal timestamp so the redisplay
                // 7-day window is anchored to the latest user interaction.
                if (remoteHasNewerDismissal) {
                    this.state.last_dismissed_at = remote.last_dismissed_at
                }
                this.scheduleWrite()
            }
        } catch {
            // Best-effort sync; never block startup on it.
        }
    }

    /** Fire-and-forget usage sync after a session ends. */
    async reportUsage(apiKey: string | null, hardwareId: string | null, usageMs: number): Promise<void> {
        try {
            const headers: Record<string, string> = { "Content-Type": "application/json", ...nativelyIdentityHeaders() }
            if (apiKey) headers["x-natively-key"] = apiKey
            noteNoticesVersion(await fetch(`${NATIVELY_API_URL}/api/reviews/prompt-state`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    hardware_id: hardwareId,
                    // Backend treats usage_ms as an INCREMENT. Send only this
                    // session's elapsed delta, never the cumulative local total.
                    event: { type: "session", usage_ms: Math.max(0, usageMs) },
                }),
                signal: AbortSignal.timeout(8000),
            }))
        } catch {
            // Best-effort.
        }
    }

    async reportEvent(apiKey: string | null, hardwareId: string | null, event: Record<string, unknown>): Promise<void> {
        try {
            const headers: Record<string, string> = { "Content-Type": "application/json", ...nativelyIdentityHeaders() }
            if (apiKey) headers["x-natively-key"] = apiKey
            noteNoticesVersion(await fetch(`${NATIVELY_API_URL}/api/reviews/prompt-state`, {
                method: "POST",
                headers,
                body: JSON.stringify({ hardware_id: hardwareId, event }),
                signal: AbortSignal.timeout(8000),
            }))
        } catch {
            // Best-effort.
        }
    }

    // ── API call helpers used by the modal ─────────────────────────────────

    async submitReview(apiKey: string | null, hardwareId: string | null, payload: {
        rating: number
        review_text: string | null
        app_version: string
        platform: string
        build_channel: string
        /** What the reviewer typed in the card's optional email line. Sent as
         *  `contact_email`, trimmed; left out when empty or not an address. */
        contact_email?: string | null
    }): Promise<{ ok: boolean; id?: string; error?: string; status?: number }> {
        try {
            const headers: Record<string, string> = { "Content-Type": "application/json", ...nativelyIdentityHeaders() }
            if (apiKey) headers["x-natively-key"] = apiKey
            // `email` (the account address, which the server keeps as it is) is
            // never sent from here, whatever a caller passes: this request's
            // only address is the one the reviewer typed. It is in no log line.
            const { contact_email, email: _accountEmail, ...rest } = payload as typeof payload & { email?: unknown }
            const contactEmail = normalizeContactEmail(contact_email)
            const body = JSON.stringify({ ...rest, ...(contactEmail ? { contact_email: contactEmail } : {}), hardware_id: hardwareId })
            const res = await this.fetchWithRetry(`${NATIVELY_API_URL}/api/reviews`, {
                method: "POST",
                headers,
                body,
                signal: AbortSignal.timeout(15_000),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok || !data?.ok) {
                return { ok: false, error: data?.errors?.[0] || data?.error || `http_${res.status}`, status: res.status }
            }
            return { ok: true, id: data.id }
        } catch (err: any) {
            // Never the raw fetch text: the modal knows this code ("No connection").
            return { ok: false, error: "network_error" }
        }
    }

    async updateTestimonial(apiKey: string | null, hardwareId: string | null, reviewId: string, payload: {
        name: string | null
        role: string | null
        company: string | null
        can_use_publicly: boolean
        display_name_publicly: boolean
    }): Promise<{ ok: boolean; error?: string; status?: number }> {
        try {
            const headers: Record<string, string> = { "Content-Type": "application/json", ...nativelyIdentityHeaders() }
            if (apiKey) headers["x-natively-key"] = apiKey
            const body = JSON.stringify({ ...payload, hardware_id: hardwareId })
            const res = await this.fetchWithRetry(`${NATIVELY_API_URL}/api/reviews/${reviewId}/testimonial-details`, {
                method: "PATCH",
                headers,
                body,
                signal: AbortSignal.timeout(15_000),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok || !data?.ok) {
                return { ok: false, error: data?.errors?.[0] || data?.error || `http_${res.status}`, status: res.status }
            }
            return { ok: true }
        } catch (err: any) {
            // Never the raw fetch text: the modal knows this code ("No connection").
            return { ok: false, error: "network_error" }
        }
    }

    async getPromptState(apiKey: string | null, hardwareId: string | null): Promise<{ ok: boolean; state?: ReviewPromptLocalState; eligible?: boolean; reason?: string }> {
        try {
            const headers: Record<string, string> = nativelyIdentityHeaders()
            if (apiKey) headers["x-natively-key"] = apiKey
            const params = new URLSearchParams()
            if (hardwareId) params.set("hwid", hardwareId)
            const url = `${NATIVELY_API_URL}/api/reviews/prompt-state?${params}`
            const res = noteNoticesVersion(await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(8000) }))
            if (!res.ok) return { ok: false }
            const data = await res.json()
            return {
                ok: true,
                state: data.state,
                eligible: !!data.eligible,
                reason: data.reason,
            }
        } catch {
            return { ok: false }
        }
    }
}

/** Get the app version (cached at module load). */
let _appVersion: string | null = null
export function getReviewAppVersion(): string {
    if (_appVersion != null) return _appVersion
    try {
        _appVersion = app.getVersion() || ""
    } catch {
        _appVersion = ""
    }
    return _appVersion || ""
}

/** Resolve the platform string the backend expects. */
export function getReviewPlatform(): "macos" | "windows" | "linux" | "other" {
    switch (process.platform) {
        case "darwin": return "macos"
        case "win32": return "windows"
        case "linux": return "linux"
        default: return "other"
    }
}

/** Hardware ID resolution — pulled lazily because the native module may
 *  load after this module (esm/cjs interop in the bundled electron). */
export async function getReviewHardwareId(): Promise<string | null> {
    try {
        const mod = loadNativeModule()
        if (mod?.getHardwareId) {
            const id = mod.getHardwareId()
            return typeof id === "string" && id.length > 0 ? id : null
        }
    } catch {
        // ignore
    }
    return null
}

/** The stored Natively API key, as it goes in x-natively-key. Throws when the
 *  credential store cannot be read. */
function readReviewApiKey(): string | null {
    const { CredentialsManager } = require("./CredentialsManager")
    const key = CredentialsManager.getInstance().getNativelyApiKey?.()
    return key && key.startsWith("natively_sk_") ? key : null
}

/** Get the natively API key for outbound calls (paid users). Free/trial
 *  users fall back to anonymous HWID-only submission (a trial token is sent as
 *  x-trial-token elsewhere; we don't mix it in here). */
export function getReviewApiKey(): string | null {
    try {
        return readReviewApiKey()
    } catch {
        return null
    }
}

/** True when a Pro licence is stored (Dodo or Gumroad), including one the
 *  identity header reads but the plan check does not name, or Pro by the
 *  licence manager. A build without the premium folder has none. Throws when
 *  the licence cannot be read. */
function hasStoredProLicence(): boolean {
    let module: any
    try {
        module = require("../../premium/electron/services/LicenseManager")
    } catch (err: any) {
        // The premium folder is absent from open-source builds: no licence.
        // Any other failure to load it is not "no licence".
        if (err?.code === "MODULE_NOT_FOUND") return false
        throw err
    }
    const manager = module.LicenseManager.getInstance()
    return !!manager.getLicenceForIdentity?.() || manager.isPremium?.() === true
}

/**
 * Whether the review card asks for an email: only for 'none'. From the same
 * stored key and licence the app already sends with a request. Throws when
 * either cannot be read; the IPC answers null then, and the card shows no field.
 */
export function getReviewIdentityKind(): ReviewIdentityKind {
    return resolveReviewIdentityKind({ readApiKey: readReviewApiKey, hasLicence: hasStoredProLicence })
}
