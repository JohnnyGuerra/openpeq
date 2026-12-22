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

export function createStereoBuffer(sampleRate, maxSeconds = 12) {
    const capacity = Math.max(1, Math.floor(sampleRate * maxSeconds));
    return {
        left: new Float32Array(capacity),
        right: new Float32Array(capacity),
        capacity,
        write: 0,
        filled: 0
    };
}

export class LiveRing {
    constructor(ring) {
        this.ring = ring;
    }

    append(ch0, ch1, offset = 0) {
        const { left, right, capacity } = this.ring;
        const count = ch0.length;
        for (let i = 0; i < count; i++) {
            const idx = (this.ring.write + i) % capacity;
            left[idx] = ch0[offset + i];
            right[idx] = ch1[offset + i];
        }
        this.ring.write = (this.ring.write + count) % capacity;
        this.ring.filled = Math.min(capacity, this.ring.filled + count);
    }

    reset() {
        this.ring.write = 0;
        this.ring.filled = 0;
    }

    take() {
        const { left, right, capacity, write, filled } = this.ring;
        const outLeft = new Float32Array(filled);
        const outRight = new Float32Array(filled);
        
        const start = (write - filled + capacity) % capacity;
        for (let i = 0; i < filled; i++) {
            const idx = (start + i) % capacity;
            outLeft[i] = left[idx];
            outRight[i] = right[idx];
        }
        
        return {
            sampleRate: undefined,
            length: filled,
            left: outLeft,
            right: outRight
        };
    }
}

if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function") {
    class LiveRingProcessor extends AudioWorkletProcessor {
        constructor() {
            super();
            this.ring = createStereoBuffer(sampleRate, 12);
            this.recording = false;
            this.silenceThreshold = 0.001;
            this.heard = false;
            
            this.port.onmessage = (e) => {
                const { type, value, reset, id } = e.data;
                if (type === "record") {
                    this.recording = !!value;
                    if (reset) {
                        this.ring.write = 0;
                        this.ring.filled = 0;
                        this.heard = false;
                    }
                } else if (type === "snapshot") {
                    const data = this.take();
                    this.port.postMessage({ type: "snapshot", id, data });
                } else if (type === "close") {
                    this.port.close();
                }
            };
        }

        process(inputs, outputs, parameters) {
            if (this.recording) {
                const input = inputs[0];
                if (input && input.length >= 2) {
                    const ch0 = input[0];
                    const ch1 = input[1];
                    
                    if (!this.heard) {
                        for (let i = 0; i < ch0.length; i++) {
                            if (Math.abs(ch0[i]) > this.silenceThreshold || Math.abs(ch1[i]) > this.silenceThreshold) {
                                this.heard = true;
                                break;
                            }
                        }
                    }
                    
                    if (this.heard) {
                        this.append(ch0, ch1);
                    }
                }
            }
            return true;
        }

        append(ch0, ch1) {
            const { left, right, capacity } = this.ring;
            for (let i = 0; i < ch0.length; i++) {
                const idx = this.ring.write;
                left[idx] = ch0[i];
                right[idx] = ch1[i];
                this.ring.write = (this.ring.write + 1) % capacity;
                this.ring.filled = Math.min(capacity, this.ring.filled + 1);
            }
        }
        
        take() {
            const { left, right, capacity, write, filled } = this.ring;
            const outLeft = new Float32Array(filled);
            const outRight = new Float32Array(filled);
            
            const start = (write - filled + capacity) % capacity;
            for (let i = 0; i < filled; i++) {
                const idx = (start + i) % capacity;
                outLeft[i] = left[idx];
                outRight[i] = right[idx];
            }
            return {
                length: filled,
                left: outLeft,
                right: outRight
            };
        }
    }
    
    registerProcessor("openpeq-live-ring", LiveRingProcessor);
}
