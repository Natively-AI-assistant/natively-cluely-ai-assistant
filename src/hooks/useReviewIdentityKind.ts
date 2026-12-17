// Whether the review card should ask for an email: the main process says whether
// this install has a Natively API key, a Pro licence, or neither
// (review:get-identity-kind). Asked each time the card opens, so a key added
// since is seen. `null` while the answer is on its way and when it failed or
// came back as something unknown: the card shows nothing extra for `null`, so a
// customer with a key never sees the field flash.

import { useEffect, useState } from "react"
import { asReviewIdentityKind } from "../lib/reviewContactEmail.mjs"

export type ReviewIdentityKind = "key" | "licence" | "none"

export function useReviewIdentityKind(isOpen: boolean): ReviewIdentityKind | null {
    const [kind, setKind] = useState<ReviewIdentityKind | null>(null)

    useEffect(() => {
        if (!isOpen) return
        let live = true
        setKind(null)
        const ask = window.electronAPI?.reviewGetIdentityKind
        if (!ask) return
        Promise.resolve(ask())
            .then((answer) => { if (live) setKind(asReviewIdentityKind(answer)) })
            .catch(() => { if (live) setKind(null) })
        return () => { live = false }
    }, [isOpen])

    return kind
}
