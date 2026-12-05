import { watch, type BigIntStats } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

export interface ReferenceFolderEntry {
    relativePath: string;
    filePath: string;
    fingerprint: string;
}

function fingerprint(stats: BigIntStats): string {
    return [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':');
}

async function directoryFingerprint(directory: string): Promise<string> {
    const stats = await lstat(directory, { bigint: true });
    if (!stats.isDirectory() || await realpath(directory) !== directory) {
        throw new Error('A reference directory is unavailable or resolves to a different location.');
    }
    return fingerprint(stats);
}

/** Store the canonical path chosen by the system picker. The selected directory must be a real folder. */
export async function resolveReferenceFolder(root: string): Promise<string> {
    if (!path.isAbsolute(root) || !(await lstat(root)).isDirectory()) {
        throw new Error('Select a local reference folder.');
    }

    const canonical = await realpath(root);
    if (canonical === path.parse(canonical).root) {
        throw new Error('Select a project folder inside the drive.');
    }
    await directoryFingerprint(canonical);
    return canonical;
}

export async function scanReferenceFolder(
    root: string,
    accepts: (filePath: string) => boolean,
): Promise<ReferenceFolderEntry[]> {
    const entries: ReferenceFolderEntry[] = [];
    const directories = new Map<string, string>();

    async function visit(directory: string, relativeDirectory: string): Promise<void> {
        directories.set(directory, await directoryFingerprint(directory));
        for (const item of await readdir(directory, { withFileTypes: true })) {
            if (item.name.startsWith('.') || item.isSymbolicLink()) continue;

            const filePath = path.join(directory, item.name);
            const relativePath = relativeDirectory ? `${relativeDirectory}/${item.name}` : item.name;
            if (item.isDirectory() && item.name.toLowerCase() !== 'node_modules') {
                await visit(filePath, relativePath);
            } else if (item.isFile() && accepts(filePath)) {
                const stats = await lstat(filePath, { bigint: true });
                if (stats.isFile()) entries.push({ relativePath, filePath, fingerprint: fingerprint(stats) });
            }
        }
    }

    await visit(root, '');
    // A partial view must never look like a batch of deletions.
    for (const [directory, before] of directories) {
        if (await directoryFingerprint(directory) !== before) {
            throw new Error('The reference folder changed during the scan.');
        }
    }
    return entries;
}

export async function verifyReferenceFolderEntry(root: string, entry: ReferenceFolderEntry): Promise<boolean> {
    const segments = entry.relativePath.split('/');
    if (segments.some(segment => !segment || segment.startsWith('.') || segment.includes(path.sep))) return false;
    const filePath = path.join(root, ...segments);
    if (filePath !== entry.filePath || path.isAbsolute(path.relative(root, filePath))) return false;

    try {
        const stats = await lstat(filePath, { bigint: true });
        return stats.isFile()
            && await realpath(root) === root
            && await realpath(filePath) === filePath
            && fingerprint(stats) === entry.fingerprint;
    } catch {
        return false;
    }
}

/** The watcher hints that a scan is needed. The scan is the source of truth. */
export function watchReferenceFolder(root: string, onChange: () => void): (() => void) | undefined {
    try {
        const watcher = watch(root, { recursive: true, persistent: false }, onChange);
        watcher.on('error', () => {
            watcher.close();
            onChange();
        });
        return () => watcher.close();
    } catch {
        return undefined;
    }
}
