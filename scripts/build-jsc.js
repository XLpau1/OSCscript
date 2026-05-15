const bytenode = require('bytenode');
const fs = require('fs');
const path = require('path');
const glob = require('glob');

const srcDir = path.join(__dirname, '..');
const files = [
    ...glob.sync('shared/**/*.js', { cwd: srcDir, ignore: '**/node_modules/**' }),
    ...glob.sync('js/**/*.js', { cwd: srcDir, ignore: '**/node_modules/**' }),
    ...glob.sync('launcher.js', { cwd: srcDir }),
];

let compiled = 0;
for (const f of files) {
    const srcPath = path.join(srcDir, f);
    const jscPath = srcPath.replace('.js', '.jsc');
    try {
        const code = fs.readFileSync(srcPath, 'utf8');
        const jsc = bytenode.compileCode(code);
        fs.writeFileSync(jscPath, jsc);
        console.log(`  [OK] ${f} → ${path.basename(jscPath)}`);
        compiled++;
    } catch (e) {
        console.error(`  [ERR] ${f}: ${e.message}`);
    }
}

console.log(`\n编译完成: ${compiled}/${files.length} 个文件`);