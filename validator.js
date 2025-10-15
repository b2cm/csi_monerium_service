// HTTP request validation using Joi schema validation library

import Joi from 'joi';

/**
 * Higher-order function that creates a validator function for a given schema
 * @param {Joi.Schema} schema - The Joi schema to validate against
 * @returns {Function} Validator function that takes payload and returns validation result
 */
const validator = (schema) => (payload) => 
    schema.validate(payload, {abortEarly: false})

/**
 * Validation schema for individual journey legs
 * Validates train journey segment data including stops, times, and dates
 */
const legSchema = Joi.object({
    train: Joi.string().required(),                                           // Train identifier (e.g., "ICE 123")
    start_stop: Joi.string().required(),                                      // Departure station name
    start_time: Joi.string().regex(/^([0-2][0-9])\:([0-5][0-9])$/),          // Departure time format: HH:MM (24h)
    start_date: Joi.string().regex(/^(2[0-9]{3})\-([0-1][0-9])\-([0-3][0-9])$/), // Departure date format: YYYY-MM-DD
    arrival_stop: Joi.string().required(),                                    // Arrival station name
    arrival_time: Joi.string().regex(/^([0-2][0-9])\:([0-5][0-9])$/),        // Arrival time format: HH:MM (24h)
    arrival_date: Joi.string().regex(/^(2[0-9]{3})\-([0-1][0-9])\-([0-3][0-9])$/) // Arrival date format: YYYY-MM-DD
})

/**
 * Validation schema for insurance policy types
 * Validates the coverage level selected by the customer
 */
const typeSchema = Joi.object({
    type: Joi.string().valid('small', 'medium', 'large').required(),         // Policy coverage level
})

// Create validator functions using the schemas
const validateLeg = validator(legSchema)       // Validates individual journey leg data
const validateType = validator(typeSchema)    // Validates policy type selection

export {validateLeg, validateType}