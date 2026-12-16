import { defineConfig } from 'vitest/config'

// Le relais est un paquet indépendant de l'application : environnement Node,
// aucun import depuis ../src.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
