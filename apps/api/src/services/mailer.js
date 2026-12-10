// Sends the sign-in code email.
//
// A "mailer" is any object with `send({ to, subject, text })`. That's the
// seam tests use: they pass a fake that records the email instead of sending
// it (no network, and the test can read the code).
//
// Which mailer runs:
// - MAIL_USER + MAIL_APP_PASSWORD set -> Gmail over SMTP (nodemailer).
// - Not set, development -> the code is printed to the API console, so
//   sign-in works locally with no email account at all.
// - Not set, production -> null: sign-in is switched off. A production server
//   must never "send" codes to its own log, where anyone with log access could
//   sign in as anyone.
import nodemailer from 'nodemailer'
import { config } from '../config.js'

export function gmailMailer({ user, pass }) {
  const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } })
  return {
    async send({ to, subject, text }) {
      await transport.sendMail({ from: `La Tienda Hombre <${user}>`, to, subject, text })
    },
  }
}

const consoleMailer = {
  async send({ to, subject, text }) {
    console.log(`\n[dev mail] to ${to}: ${subject}\n${text}\n`)
  },
}

export function defaultMailer() {
  if (config.mail) return gmailMailer(config.mail)
  if (!config.isProduction) return consoleMailer
  return null
}

export function signInEmail(code) {
  return {
    subject: `${code} is your La Tienda Hombre sign-in code`,
    text: [
      `Your sign-in code is ${code}`,
      '',
      'It works once, for 10 minutes. If you did not ask for it, ignore this email: nobody can sign in without the code.',
      '',
      'We never ask for this code by phone or chat.',
      '— La Tienda Hombre',
    ].join('\n'),
  }
}
