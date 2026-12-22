/**
 * @license MIT
 * Copyright (c) EduardR02/unveil-eq
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 */

export const AUTOEQ_BIN_BINS = 121;
export const AUTOEQ_BIN_FREQS = Float64Array.from({ length: AUTOEQ_BIN_BINS }, (_, i) => 20 * 2 ** (i / 12));

export function parseAutoEqBinaryCatalog(namesText, binaryBuffer) {
    const names = namesText.replace(/\r?\n$/, "").split(/\r?\n/).filter(n => n.length > 0);
    
    let buffer;
    if (binaryBuffer instanceof ArrayBuffer) {
        buffer = new Int8Array(binaryBuffer);
    } else if (ArrayBuffer.isView(binaryBuffer)) {
        buffer = new Int8Array(binaryBuffer.buffer, binaryBuffer.byteOffset, binaryBuffer.byteLength);
    } else {
        throw new Error("Invalid binaryBuffer type");
    }

    if (buffer.byteLength !== names.length * AUTOEQ_BIN_BINS) {
        throw new Error(`Binary buffer size mismatch: expected ${names.length * AUTOEQ_BIN_BINS}, got ${buffer.byteLength}`);
    }

    return { names, data: buffer, count: names.length };
}

export function getCurveFromBinaryCatalog(catalog, index) {
    if (index < 0 || index >= catalog.count) {
        throw new RangeError("Index out of bounds");
    }

    const db = new Float64Array(AUTOEQ_BIN_BINS);
    const start = index * AUTOEQ_BIN_BINS;
    for (let i = 0; i < AUTOEQ_BIN_BINS; i++) {
        db[i] = catalog.data[start + i] / 10.0;
    }

    return { freqs: AUTOEQ_BIN_FREQS, db };
}

export function searchBinaryCatalog(catalog, query, maxResults = 24) {
    const lowerQuery = query.toLowerCase();
    const results = [];
    
    for (let i = 0; i < catalog.count; i++) {
        if (catalog.names[i].toLowerCase().includes(lowerQuery)) {
            results.push({
                name: catalog.names[i],
                source: "AutoEq Offline",
                binaryIndex: i,
                isBinaryCurve: true
            });
            if (results.length >= maxResults) break;
        }
    }
    
    return results;
}
