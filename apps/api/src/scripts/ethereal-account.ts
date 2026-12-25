import nodemailer from 'nodemailer';

// Crea un buzón falso de Ethereal para los mails de desarrollo (no salen a nadie).
const account = await nodemailer.createTestAccount();
console.log('Pegá estas líneas en el .env:\n');
console.log('MAIL_PROVIDER=ethereal');
console.log(`SMTP_USER=${account.user}`);
console.log(`SMTP_PASS=${account.pass}`);
console.log(`\nLos mails se ven en ${account.web} (entrando con ese usuario y contraseña).`);
