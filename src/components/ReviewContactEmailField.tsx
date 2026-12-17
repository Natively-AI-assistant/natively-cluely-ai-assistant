// The review card's optional email (2026-12-17): the note box's own markup and
// classes, in one line. No style of its own. It is drawn only for a person with
// neither a Natively API key nor a Pro licence (identityKind 'none'); for
// anyone else, and until the answer is known, it is not drawn at all.
//
// A wrong-looking address gets one short line once the person has left the box.
// It never stops the review: the card sends the review without the address.

import React, { useRef } from "react"
import { contactEmailLooksWrong } from "../lib/reviewContactEmail.mjs"

const LABEL = "Email (optional), so we can follow up"
const HINT = "Check the email, or leave it empty"

interface ReviewContactEmailFieldProps {
    identityKind: string | number | null | undefined
    value: string
    touched: boolean
    onChange: (value: string) => void
    onBlur: () => void
    disabled: boolean
}

export const ReviewContactEmailField: React.FC<ReviewContactEmailFieldProps> = ({
    identityKind, value, touched, onChange, onBlur, disabled,
}) => {
    const inputRef = useRef<HTMLInputElement | null>(null)
    if (identityKind !== "none") return null
    return (
        <>
            <div
                className="review-note"
                onClick={(e) => { if (e.target === e.currentTarget) inputRef.current?.focus() }}
            >
                <input
                    ref={inputRef}
                    type="email"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    onBlur={onBlur}
                    placeholder={LABEL}
                    aria-label={LABEL}
                    autoComplete="email"
                    spellCheck={false}
                    disabled={disabled}
                    className="review-note-input"
                    // The note box keeps 36px on the right for its character
                    // counter; this line has no counter, and the label is long.
                    style={{ paddingRight: 14 }}
                />
            </div>
            {touched && contactEmailLooksWrong(value) && <p className="review-fineprint" role="status">{HINT}</p>}
        </>
    )
}
