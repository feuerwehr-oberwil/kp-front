import { appFetch } from './fetch'

self.fetch = appFetch(self.fetch.bind(self))
