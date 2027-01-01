// Import this first in a test file whose classes would dial out: nothing leaves
// the computer. Names are not looked up, and a connection to anywhere else
// finds what `outside.answers` says: false = no network, true = the server is
// there, 'never' = the packets vanish.
import net from 'node:net';
import dns from 'node:dns';

const here = (host) => !host || /^(127\.|localhost$|::1$)/.test(host);
export const outside = { answers: false, tried: [] };

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = options && typeof options === 'object' ? (options.path ? undefined : options.host) : (typeof args[1] === 'string' ? args[1] : undefined);
    if (here(host)) return connect.apply(this, args);
    outside.tried.push(host);
    if (outside.answers === true) process.nextTick(() => this.emit('connect'));
    else if (!outside.answers) process.nextTick(() => this.destroy(Object.assign(new Error(`connect ENETUNREACH ${host}`), { code: 'ENETUNREACH', syscall: 'connect' })));
    return this;
};
const lookup = dns.lookup;
const unknown = (host) => Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo' });
dns.lookup = (host, options, done) => {
    if (here(host)) return lookup.call(dns, host, options, done);
    const answer = done ?? options;
    process.nextTick(() => (outside.answers ? answer(null, '192.0.2.1', 4) : answer(unknown(host))));
};
dns.resolve4 = (host, done) => process.nextTick(() => done(unknown(host)));
