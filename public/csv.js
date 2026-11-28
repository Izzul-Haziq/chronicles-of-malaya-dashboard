// CSV helpers shared by the admin export and each account's own export, so the
// quoting rules cannot drift apart.

/** Escapes one CSV field (RFC 4180 style). */
export function csvField(value) {
    const text = String(value ?? "");
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Joins a header row and already-escaped data rows into an RFC-4180 document. */
export function csvDocument(header, rows) {
    return [header.join(","), ...rows].join("\r\n");
}

export function downloadText(filename, text) {
    const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}
