import {createContext} from 'react'
import type {Context} from './contract'

export const GuideContext = createContext<Context|null>(null)
