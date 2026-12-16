import { describe, expect, it } from 'vitest'
import { AiError } from '../ai/client'
import { WeekIncompleteError } from '../domain/planner'
import { describeGenerationError } from './errors'

describe('describeGenerationError', () => {
  it('asks for the access key when none is saved', () => {
    expect(describeGenerationError(new AiError('no-key', 'x'))).toBe(
      "Ajoutez votre clé d'accès à l'IA dans Réglages.",
    )
  })

  it('says the key looks invalid on 401 and 403', () => {
    for (const status of [401, 403]) {
      expect(describeGenerationError(new AiError('api', 'refus', { status }))).toBe(
        "La clé d'accès à l'IA semble invalide. Vérifiez-la dans Réglages.",
      )
    }
  })

  it('says there are too many requests on 429', () => {
    expect(describeGenerationError(new AiError('api', 'trop', { status: 429 }))).toBe(
      "L'IA reçoit trop de requêtes. Réessayez dans quelques minutes.",
    )
  })

  it('says the network is needed when offline', () => {
    expect(describeGenerationError(new AiError('offline', 'hors ligne'))).toBe(
      'Pas de connexion Internet : la génération a besoin du réseau.',
    )
  })

  it('explains that the generation was stopped when the call budget is exhausted, without key material', () => {
    const text = describeGenerationError(new AiError('api', 'x sk-ant-api03-ABCDEFGH1234', { reason: 'budget', fatal: true }))
    expect(text).toBe("Trop d'essais : la génération a été arrêtée pour limiter les coûts. Réessayez ou ajustez vos réglages.")
  })

  it('wraps the message of any other AI error', () => {
    expect(describeGenerationError(new AiError('api', "L'IA a renvoyé une erreur (erreur 500).", { status: 500 }))).toBe(
      "L'IA n'a pas pu répondre (L'IA a renvoyé une erreur (erreur 500)).",
    )
  })

  it('never leaks key material from an error message', () => {
    const text = describeGenerationError(new AiError('api', 'clé sk-ant-api03-ABCDEFGH1234 refusée', { status: 500 }))
    expect(text).not.toContain('sk-ant')
    expect(text).not.toContain('ABCDEFGH')
  })

  it('gives the missing meal count of an incomplete week with up to 3 reasons', () => {
    const text = describeGenerationError(new WeekIncompleteError(4, ['a', 'b', 'c', 'd']))
    expect(text).toBe('Impossible de compléter la semaine : 4 repas manquants.\n• a\n• b\n• c')
  })

  it('uses the singular for one missing meal and no bullets without reasons', () => {
    expect(describeGenerationError(new WeekIncompleteError(1, []))).toBe(
      'Impossible de compléter la semaine : 1 repas manquant.',
    )
  })

  it('falls back to a generic message for anything else', () => {
    for (const e of [new Error('boom'), 'texte', null, undefined, { a: 1 }]) {
      expect(describeGenerationError(e)).toBe('Une erreur est survenue pendant la génération.')
    }
  })
})
