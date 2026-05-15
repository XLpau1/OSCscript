const path = require('path');

module.exports = function getOscshield(callerDir) {
    const candidates = [
        path.join(callerDir, 'oscshield.node'),
        path.join(callerDir, 'native', 'build', 'Release', 'oscshield.node'),
        path.join(callerDir, '..', 'native', 'build', 'Release', 'oscshield.node'),
        path.join(__dirname, 'oscshield.node'),
        path.join(__dirname, '..', 'native', 'build', 'Release', 'oscshield.node'),
    ];
    for (const p of candidates) {
        try { return require(p); } catch (e) {}
    }
    console.error('[FATAL] oscshield.node 未找到，应用无法启动');
    console.error('[FATAL] 尝试过的路径:', candidates.join(', '));
    process.exit(1);
};