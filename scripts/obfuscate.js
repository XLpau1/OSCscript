const obfuscator = require('javascript-obfuscator');
const fs = require('fs');
const path = require('path');
const glob = require('glob');

const srcDir = path.join(__dirname, '..');
const files = [
    ...glob.sync('shared/**/*.js', { cwd: srcDir, ignore: '**/node_modules/**' }),
    ...glob.sync('js/**/*.js', { cwd: srcDir, ignore: '**/node_modules/**' }),
    ...glob.sync('launcher.js', { cwd: srcDir }),
];

const options = {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.75,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.4,
    stringArray: true,
    stringArrayThreshold: 0.75,
    splitStrings: true,
    splitStringsChunkLength: 5,
    identifierNamesGenerator: 'hexadecimal',
    transformObjectKeys: true,
    unicodeEscapeSequence: true,
    simplify: true,
    target: 'node'
};

let obfuscated = 0;
for (const f of files) {
    const srcPath = path.join(srcDir, f);
    try {
        const code = fs.readFileSync(srcPath, 'utf8');
        const result = obfuscator.obfuscate(code, options);
        fs.writeFileSync(srcPath, result.getObfuscatedCode());
        console.log(`  [OK] ${f}`);
        obfuscated++;
    } catch (e) {
        console.error(`  [ERR] ${f}: ${e.message}`);
    }
}

console.log(`\n混淆完成: ${obfuscated}/${files.length} 个文件`);