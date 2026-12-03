/**
 * Single implementation shared with the provisioning scripts. Keeping the
 * scrypt encoder here means `create-user`, `set-password` and the login route
 * can never drift apart.
 */
export { hashPassword, verifyPassword } from "../scripts/password.mjs";
