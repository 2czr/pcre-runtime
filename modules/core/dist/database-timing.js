// PostgreSQL clock_timestamp() can jump in either direction. Never clamp a
// signed residual to zero or mix an invalid interval into a valid aggregate.
// The frame timer remains monotonic and usable even if a split is unavailable.
export function measureFrame(t, frame, route, projection) {
    t.frameElapsed = (t.frameElapsed ?? 0) + frame;
    const scan = frame - route;
    const other = scan - (projection ?? 0);
    if (!Number.isFinite(route) || route < 0 || !Number.isFinite(other) || other < 0 ||
        (projection !== undefined && (!Number.isFinite(projection) || projection < 0))) {
        t.clockMismatch = (t.clockMismatch ?? 0) + 1;
        // First invalid split retained for diagnostics, even in a multi-frame call.
        if (t.clockMismatch === 1) {
            t.invalidFrame = frame;
            if (Number.isFinite(route))
                t.invalidRoute = route;
            if (Number.isFinite(projection))
                t.invalidProjection = projection;
        }
        delete t.route;
        delete t.scan;
        delete t.projection;
        delete t.scanOther;
        return;
    }
    if (t.clockMismatch)
        return;
    t.route = (t.route ?? 0) + route;
    t.scan = (t.scan ?? 0) + scan;
    if (projection !== undefined) {
        t.projection = (t.projection ?? 0) + projection;
        t.scanOther = (t.scanOther ?? 0) + other;
    }
}
