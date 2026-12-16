import { z } from 'zod'

import { TOPLIST_PERIOD_TYPES } from '../period-type.js'

export const periodTypeSchema = z.enum(TOPLIST_PERIOD_TYPES)
