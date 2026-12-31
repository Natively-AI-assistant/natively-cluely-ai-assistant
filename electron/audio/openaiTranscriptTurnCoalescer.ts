/**
 * Coalesces OpenAI Realtime GA transcription events into phrase-level turns.
 *
 * The server may emit one `conversation.item.input_audio_transcription.completed`
 * event per VAD commit (sometimes a single word). Downstream UI treats each final
 * as a separate queue row — we hold finals until `input_audio_buffer.speech_stopped`.
 *
 * ORDER (measured live 2026-09-23, gpt-4o-transcribe, server_vad): for a turn
 * the server emits speech_stopped FIRST — that stop is what commits the audio —
 * and the transcription deltas + completed arrive AFTER it. Holding the final
 * until speech_stopped alone therefore emitted nothing at the stop, and the
 * turn's final only surfaced as the "orphan" of the NEXT speech_started (or on
 * stop()): a whole turn late. So a stop that finds no text yet marks the turn
 * as ended, and the completed event that follows finalizes it
 * (takeAwaitedFinal). Word-level completeds that arrive BEFORE the stop keep
 * the original behaviour.
 *
 * MORE THAN ONE TURN (2026-12-26): who goes on speaking a moment after a pause
 * starts the next turn before the text of the last one has come. That start used
 * to forget that a turn was waiting: its final came only when the next one ended,
 * the next one's a whole turn later, and words already shown were there twice.
 * Stopped turns now wait in a row, and a text goes to the turn it belongs to: by
 * its item_id (the order of completed events is not guaranteed), without one to
 * the turn that has waited longest.
 */

interface Turn {
    id?: string;
    deltas: string;
    completed: string[];
    /** Stopped, and its completed event has come (possibly without any words). */
    done?: boolean;
}

const newTurn = (id?: string): Turn => ({ id, deltas: '', completed: [] });

/** Turns waiting for a text that never came (the service failed on them) are not kept for ever. */
const MAX_WAITING = 8;

function textOf(turn: Turn): string | null {
    const joined = turn.completed.join(' ');
    const deltas = turn.deltas.trim();
    return (joined.length >= deltas.length ? joined : deltas) || null;
}

export class OpenAITranscriptTurnCoalescer {
    /** The turn being spoken. */
    private open: Turn = newTurn();
    /** Turns that stopped without a text, which is still to come; the oldest first. */
    private waiting: Turn[] = [];

    /** Begin a new speech turn; hands out the text of a turn that never stopped. */
    onSpeechStarted(itemId?: string): string | null {
        const orphan = textOf(this.open);
        this.open = newTurn(itemId);
        return orphan;
    }

    /** Append incremental delta text; returns that turn's text so far for UI preview. */
    onDelta(delta: string, itemId?: string): string | null {
        const turn = this.turnOf(itemId);
        turn.deltas += delta;
        return textOf(turn);
    }

    /** Record a completed segment without emitting a final turn yet; returns that turn's text so far. */
    onCompleted(transcript: string, itemId?: string): string | null {
        const turn = this.turnOf(itemId);
        const text = transcript.trim();
        if (text) {
            turn.completed.push(text);
            // Deltas of a next segment go on from here.
            const joined = turn.completed.join(' ');
            if (joined.length > turn.deltas.length) turn.deltas = joined;
        }
        if (turn !== this.open) turn.done = true;
        return textOf(turn);
    }

    /** The service could not transcribe this turn: nothing more will come for it. */
    onFailed(itemId?: string): string | null {
        const turn = this.turnOf(itemId);
        if (turn === this.open) return null;
        this.waiting.splice(this.waiting.indexOf(turn), 1);
        return textOf(turn);
    }

    /** End of utterance — emit one coalesced final turn (or await its transcription). */
    onSpeechStopped(itemId?: string): string | null {
        const turn = this.open;
        this.open = newTurn();
        const text = textOf(turn);
        if (text) return text;
        if (itemId) turn.id = itemId;
        this.waiting.push(turn);
        if (this.waiting.length > MAX_WAITING) this.waiting.shift();
        return null;
    }

    /**
     * Call after onCompleted(): the final for a turn whose speech_stopped came
     * before its transcription, or null when no stopped turn is complete.
     */
    takeAwaitedFinal(): string | null {
        const at = this.waiting.findIndex((turn) => turn.done);
        return at < 0 ? null : textOf(this.waiting.splice(at, 1)[0]);
    }

    /** Flush any pending text (e.g. on stop()/finalize()). */
    flush(): string | null {
        const text = this.getPartialText();
        this.reset();
        return text;
    }

    reset(): void {
        this.open = newTurn();
        this.waiting = [];
    }

    /** Everything that has no final yet. */
    getPartialText(): string | null {
        return [...this.waiting, this.open].map(textOf).filter(Boolean).join(' ') || null;
    }

    private turnOf(itemId?: string): Turn {
        const known = itemId && [...this.waiting, this.open].find((turn) => turn.id === itemId);
        return known || this.waiting.find((turn) => !itemId || !turn.id) || this.open;
    }
}
