const pk = '-----BEGIN RSA PUBLIC KEY-----\nMIIBCgKCAQEAx9x5itWo6wZkJRnLen7WnO8/Puz+AYHqeAvs/4N8BXBC1FIJmttA\nGOw4uGgLKLmb33Vmp8tXP5vZu1e8s5jbvim5PzHHNNYykMq8hI4NWAo1hxb8h9mC\nICWDt1YP60i2ebxIkMYtXvECPxk1k3LkTB5uQdm4Zh2vZ+/7M/USy+keNH4wGWwH\nl78Pqnbmo8ky1NpHmNFqrkyfho18ghbXymxkfQZ7Hw4yzLnEFW4srSTijYao0ygx\nG5McddcaRTgKIFcyBOUHTJrhIxAPHts/DhQoFxpLci1U4fGzfDb1JP06me7Mbel5\nDd1mNewGEcx4dksbX+awxONcb4xYy5hiywIDAQAB\n-----END RSA PUBLIC KEY-----\n';
const bytes = Buffer.from(pk, 'ascii');
const half = Math.floor(bytes.length / 2);
const A = bytes.slice(0, half);
const B = bytes.slice(half);

function fmt(arr, offset) {
    const lines = [];
    for (let i = 0; i < arr.length; i += 8) {
        const line = [];
        for (let j = i; j < Math.min(i + 8, arr.length); j++) {
            line.push('0x' + (arr[j] ^ ((offset + j) & 0xFF)).toString(16).padStart(2, '0').toUpperCase());
        }
        lines.push('    ' + line.join(', '));
    }
    return lines.join(',\n');
}

console.log('static const uint8_t PK_HALF_A[' + A.length + '] = {');
console.log(fmt(A, 0));
console.log('};');
console.log();
console.log('static const uint8_t PK_HALF_B[' + B.length + '] = {');
console.log(fmt(B, half));
console.log('};');
