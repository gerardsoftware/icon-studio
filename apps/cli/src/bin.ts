#!/usr/bin/env node
import { createApp } from './cli.ts';

process.exitCode = await createApp().execute();
