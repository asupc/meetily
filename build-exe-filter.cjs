const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');
const { stripVTControlCharacters } = require('node:util');

async function* withoutWarnings(source) {
    let pending = Buffer.alloc(0);
    let previous;

    function isWarning(line) {
        // 只转换用于匹配的副本；非警告行保留原始字节和换行。
        const text = stripVTControlCharacters(line.toString('utf8')).trimEnd();
        const context = previous;
        previous = undefined;
        if (/^\s*warning:/i.test(text) || (context === 'cargo' &&
            /^\s*(?:package:|workspace:|-->|:::|\.\.\.$|(?:\d+\s+)?\||=\s+(?:note|help|warning):)/.test(text))) {
            previous = 'cargo';
            return true;
        }
        if (/^\(node:\d+\)\s+\w*Warning:/.test(text)) {
            previous = 'node';
            return true;
        }
        return /^\s*(?:Warn\s|WARN(?:\s|:))/.test(text) ||
            (context === 'node' && /^\(Use .* to show where the warning was created\)$/.test(text));
    }

    for await (const chunk of source) {
        const buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let start = 0;
        for (let end; (end = buffer.indexOf(0x0a, start)) !== -1; start = end + 1) {
            const line = buffer.subarray(start, end + 1);
            if (!isWarning(line)) yield line;
        }
        pending = buffer.subarray(start);
    }
    if (pending.length && !isWarning(pending)) yield pending;
}

const forwardedArgs = process.argv.slice(2).filter((arg) => arg !== '--auto');
const build = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', '.\\build-exe.cmd', '--no-pause', ...forwardedArgs], {
    cwd: __dirname,
    env: { ...process.env, MEETILY_BUILD_EXE_FILTER: '1' },
    stdio: ['inherit', 'pipe', 'pipe'],
});

Promise.all([
    once(build, 'close'),
    pipeline(build.stdout, withoutWarnings, process.stdout, { end: false }),
    pipeline(build.stderr, withoutWarnings, process.stderr, { end: false }),
]).then(([[code]]) => {
    process.exitCode = code ?? 1;
}).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
