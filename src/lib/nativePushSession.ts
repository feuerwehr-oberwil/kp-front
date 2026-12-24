// Cold starts use the restored session. After logout, only an authenticated login admits an account.
let account: string | null | undefined

export function setPushSession(userId: string | null) {
  account = userId
}

export function allowsPushSession(userId?: string) {
  return account === undefined || (account !== null && account === userId)
}
