// Runs once, on the first start of an empty MongoDB volume: creates the API's least-privilege user.
const user = process.env.MONGO_APP_USER;
const pwd = process.env.MONGO_APP_PASSWORD;
if (!user || !pwd) throw new Error('MONGO_APP_USER / MONGO_APP_PASSWORD missing');
db.getSiblingDB('boutique_db').createUser({ user, pwd, roles: [{ role: 'readWrite', db: 'boutique_db' }, { role: 'dbAdmin', db: 'boutique_db' }] });
