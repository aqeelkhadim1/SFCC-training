'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const cartridge = path.resolve(__dirname, '../../cartridges/app_custom_cartridge');
const method = 'STORE_CREDIT';
const processor = { ID: 'STORE_CREDIT_PROCESSOR' };
const orderNumber = 'order-1';
const hookScript = path.join(cartridge, 'cartridge/scripts/hooks/payment/processor/store_credit.js');
const source = fs.readFileSync(hookScript, 'utf8');

class Money {
    constructor(value, currencyCode = 'USD', available = true) {
        Object.assign(this, { value, currencyCode, available });
    }
}

function fixture() {
    const basketInstruments = [];
    let undo;

    function mutate(apply, revert) {
        assert.ok(undo, 'Payment changes must be made in Transaction.wrap');
        apply();
        undo.push(revert);
    }

    function instrument(amount, paymentMethod = method) {
        const transaction = { amount, status: 0 };
        for (const property of ['transactionID', 'paymentProcessor']) {
            const setter = 'set' + property[0].toUpperCase() + property.slice(1);
            transaction[setter] = (value) => {
                const previous = transaction[property];
                mutate(() => { transaction[property] = value; }, () => { transaction[property] = previous; });
            };
        }
        return { paymentMethod, paymentTransaction: transaction };
    }

    const basket = {
        currencyCode: 'USD',
        getPaymentInstruments: (id) => basketInstruments.filter((entry) => entry.paymentMethod === id),
        removePaymentInstrument(entry) {
            const index = basketInstruments.indexOf(entry);
            mutate(() => basketInstruments.splice(index, 1), () => basketInstruments.splice(index, 0, entry));
        },
        createPaymentInstrument(id, amount) {
            const entry = instrument(amount, id);
            mutate(() => basketInstruments.push(entry), () => basketInstruments.pop());
            return entry;
        }
    };
    const deps = {
        'dw/system/Transaction': {
            wrap(run) {
                undo = [];
                try {
                    return run();
                } catch (error) {
                    undo.reverse().forEach((revert) => revert());
                    throw error;
                } finally {
                    undo = undefined;
                }
            }
        },
        'dw/value/Money': Money,
        'dw/web/Resource': { msg: (key, bundle) => {
            assert.equal(bundle, 'checkout');
            return key;
        } },
        '*/cartridge/scripts/helpers/storeCredit': { METHOD: method, PROCESSOR: processor.ID },
        '*/cartridge/scripts/util/collections': { forEach: (entries, callback) => entries.forEach(callback) }
    };
    const hooks = {};
    new Function('require', 'exports', source)((name) => {
        assert.ok(Object.hasOwn(deps, name), name);
        return deps[name];
    }, hooks);

    return { basket, basketInstruments, instrument,
        handle: (amount, id = method) => hooks.Handle(basket, { amount }, id),
        authorize: (entry, handler = processor, number = orderNumber) => hooks.Authorize(number, entry, handler) };
}

function expectError(result, key = 'error.payment.not.valid') {
    assert.deepEqual(result, { fieldErrors: [], serverErrors: [key], error: true });
}

test('registers both processor methods through the custom cartridge hook manifest', () => {
    const manifest = require(path.join(cartridge, 'package.json'));
    const hooks = require(path.resolve(cartridge, manifest.hooks)).hooks;
    const hook = hooks.find((entry) => entry.name === 'app.payment.processor.' + processor.ID.toLowerCase());
    assert.equal(require.resolve(path.resolve(cartridge, hook.script)), hookScript);
    assert.deepEqual(fixture().handle(new Money(1)), { fieldErrors: [], serverErrors: [], error: false });
});

test('Handle stages the requested amount and replaces only existing Store Credit instruments', () => {
    const f = fixture();
    const card = f.instrument(new Money(30), 'CREDIT_CARD');
    f.basketInstruments.push(card, f.instrument(new Money(25)));

    assert.equal(f.handle(new Money(80)).error, false);
    assert.equal(f.basketInstruments.length, 2);
    assert.equal(f.basketInstruments[0], card);
    assert.equal(f.basketInstruments[1].paymentMethod, method);
    assert.equal(f.basketInstruments[1].paymentTransaction.amount.value, 80);
});

test('Handle requires a positive Money amount in the basket currency', () => {
    const f = fixture();
    for (const amount of [undefined, 70, new Money(0), new Money(-1), new Money(50, 'USD', false), new Money(50, 'EUR')]) {
        expectError(f.handle(amount));
    }
    assert.deepEqual(f.basketInstruments, []);
});

test('Handle rejects a different method and preserves instruments on failure', () => {
    const f = fixture();
    const existing = f.instrument(new Money(20));
    f.basketInstruments.push(existing);
    expectError(f.handle(new Money(30), 'CREDIT_CARD'));
    f.basket.createPaymentInstrument = () => { throw new Error('creation failed'); };
    expectError(f.handle(new Money(30)), 'error.technical');
    assert.deepEqual(f.basketInstruments, [existing]);
});

test('Authorize writes only the native transaction metadata on success or retry', () => {
    const f = fixture();
    const entry = f.instrument(new Money(70));
    assert.equal(f.authorize(entry).error, false);
    const transaction = entry.paymentTransaction;
    assert.equal(transaction.transactionID, orderNumber);
    assert.equal(transaction.paymentProcessor, processor);
    assert.equal(transaction.type, undefined);
    assert.equal(transaction.status, 0);
    assert.equal(f.authorize(entry).error, false);
    assert.equal(transaction.amount.value, 70);
});

test('Authorize rejects an unrelated processor or instrument', () => {
    const f = fixture();
    const entry = f.instrument(new Money(70));
    expectError(f.authorize(entry, { ID: 'BASIC_CREDIT' }));
    expectError(f.authorize(f.instrument(new Money(70), 'CREDIT_CARD')));
    assert.equal(entry.paymentTransaction.transactionID, undefined);
    assert.equal(entry.paymentTransaction.status, 0);
});

test('Authorize rolls back an authorization write failure', () => {
    const f = fixture();
    const entry = f.instrument(new Money(40));
    const transaction = entry.paymentTransaction;
    transaction.setPaymentProcessor = () => { throw new Error('authorization write failed'); };
    expectError(f.authorize(entry), 'error.technical');
    assert.equal(transaction.transactionID, undefined);
    assert.equal(transaction.paymentProcessor, undefined);
    assert.equal(transaction.status, 0);
});
