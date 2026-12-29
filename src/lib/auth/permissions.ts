// Moderator role is now determined via Firebase custom claims
// To set up custom claims:
// 1. Go to Firebase Console → Authentication
// 2. Select user → Custom Claims (JSON)
// 3. Add: { "moderator": true }
//
// Usage: const token = await firebaseUser.getIdTokenResult()
//        isModerator(token)

import { IdTokenResult } from 'firebase/auth'

/**
 * Check if user is a moderator via Firebase custom claims
 * @param token Firebase ID token result containing claims
 * @returns true if user has moderator: true in custom claims
 */
export const isModerator = (token?: IdTokenResult | null): boolean => {
	if (!token) return false
	return token?.claims?.moderator === true
}

// isModeratorEmail удалена 29.12.2026 (пункт 41 аудита). Она уже ничего не
// делала: возвращала `false` и писала предупреждение в журнал. Право модератора
// живёт в заявке токена — `isModerator` выше, — а опознание по почте было
// прежним способом и ушло вместе с ним.
