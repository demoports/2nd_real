
// IBXM JavaScript replay by Martin Cameron, vendored from
// https://github.com/martincameron/micromod (revision 83b5d9a).
// See the adjacent IBXM.LICENSE.txt. The pattern-delay ordering fix below is an
// upstream correctness fix (a row carrying both SEx and a speed change must
// apply them in ST3's order); it is inert for Second Reality, whose two modules
// use S only as SDx.

// The Second Reality modules use this subset of Scream Tracker commands.
// Export it so fixture tests detect any newly required command. Their S
// commands are limited to SDx (note delay).
const IBXM_SECOND_REALITY_S3M_EFFECTS = Object.freeze([
	"A", "B", "C", "D", "E", "F", "G", "H", "J", "K", "O", "Q", "S"
]);

// Released STMIK 3.00 table at 0A24; octave shifts precede C2-rate division.
const IBXM_STMIK_NOTE_PERIODS = Object.freeze([
	27392, 25856, 24384, 23040, 21696, 20480,
	19328, 18240, 17216, 16256, 15360, 14512
]);

function positiveRationalTerm( value, label ) {
	if( typeof value == "bigint" ) {
		if( value <= 0n ) throw new RangeError( label + " must be positive!" );
		return value;
	}
	if( typeof value == "number" ) {
		if( !Number.isSafeInteger( value ) || value <= 0 ) {
			throw new RangeError( label + " must be a positive safe integer!" );
		}
		return BigInt( value );
	}
	if( typeof value == "string" && /^[1-9][0-9]*$/.test( value ) ) {
		return BigInt( value );
	}
	throw new RangeError( label + " must be a positive integer!" );
}

function IBXMReplay( module, samplingRate, options ) {
	options = options || {};
	var instance = this;
	var stmikGusSamples = null, stmikPhysicalChannels = null;
	var stmikRefreshBound = 1, stmikPCMUsed = false, stmikSequencerOnly = false;
	if( options.stmikGusSamples != null ) {
		if( options.stmikCompatibility !== true || !module.isS3M ||
			!Array.isArray( module.s3mPhysicalChannels ) ||
			module.s3mPhysicalChannels.length != module.numChannels ||
			new Set( module.s3mPhysicalChannels ).size != module.numChannels ||
			module.s3mPhysicalChannels.some( value => !Number.isInteger( value ) || value < 0 || value > 15 ) ||
			!Array.isArray( options.stmikGusSamples.instruments ) ||
			options.stmikGusSamples.instruments.length != module.numInstruments + 1 ) {
			throw new RangeError( "Native driver inputs require STMIK S3M physical channels and prepared sample metadata!" );
		}
		stmikPhysicalChannels = module.s3mPhysicalChannels.slice();
		stmikGusSamples = options.stmikGusSamples.instruments.map( function( instrument, index ) {
			if( index == 0 || !instrument || instrument.type != 1 ) return null;
			var result = {};
			for( var field of [ "sampleBase", "sampleEnd", "sampleLoop" ] ) {
				var value = instrument[ field ];
				if( !Number.isInteger( value ) || value < 0 || value > 0xFFFF ) {
					throw new RangeError( "Missing or invalid prepared STMIK sample " + field + "!" );
				}
				result[ field ] = value;
			}
			return Object.freeze( result );
		} );
		Object.freeze( stmikGusSamples );
	}
	Object.defineProperty( this, "stmikGusSamples", { value: stmikGusSamples } );
	this.getStmikDriverInputs = function() {
		if( !stmikGusSamples ) throw new Error( "STMIK driver inputs require prepared stmikGusSamples metadata!" );
		var result = Array.from( { length: 16 }, function( _, physicalChannel ) {
			return { physicalChannel: physicalChannel, dirty: false, resetPositionCache: false,
				mixedVolume: 0, commandPosition: 0, sampleEnd: 0, sampleLoop: 0, sampleBase: 0, speed: 0 };
		} );
		channels.forEach( function( channel, index ) {
			var physical = stmikPhysicalChannels[ index ];
			result[ physical ] = { physicalChannel: physical, ...channel.getStmikDriverInputs() };
		} );
		return result;
	}
	this.advanceStmikTick = function() {
		if( !stmikGusSamples ) throw new Error( "Sequencer-only stepping requires prepared stmikGusSamples metadata!" );
		if( stmikPCMUsed ) throw new Error( "Reset before switching from mixed PCM to sequencer-only stepping!" );
		if( tickSchedule && tickSchedulePosition + 1 >= tickSchedule.length )
			throw new RangeError( "Cannot advance past the final scheduled STMIK tick!" );
		stmikSequencerOnly = true;
		var length = nextTickLen();
		seqTick();
		return length;
	}
	var stmikInitialChannels = null;
	if( options.stmikInitialChannels != null ) {
		if( options.stmikCompatibility !== true || !Array.isArray( options.stmikInitialChannels ) ||
			options.stmikInitialChannels.length != module.numChannels ) {
			throw new RangeError( "Native retained state requires one record per STMIK channel!" );
		}
		stmikInitialChannels = Array.from( options.stmikInitialChannels, function( state ) {
			if( !state || !Number.isInteger( state.volume ) || state.volume < 0 || state.volume > 63 ||
				!Number.isInteger( state.silentRows ) || state.silentRows < 0 || state.silentRows > 255 ) {
				throw new RangeError( "Invalid native retained volume or silence counter!" );
			}
			var sourceFrequencyHz = state.sourceFrequencyHz ?? 0;
			var c2Rate = state.c2Rate ?? 0;
			var sampleLoop = state.sampleLoop ?? 0;
			if( !Number.isInteger( sourceFrequencyHz ) || sourceFrequencyHz < 0 || sourceFrequencyHz > 0xFFFFFFFF ||
				!Number.isInteger( c2Rate ) || c2Rate < 0 || c2Rate > 0xFFFF ||
				!Number.isInteger( sampleLoop ) || sampleLoop < 0 || sampleLoop > 0xFFFF ) {
				throw new RangeError( "Invalid native retained frequency or C2 rate!" );
			}
			return { volume: state.volume, silentRows: state.silentRows,
				sourceFrequencyHz: sourceFrequencyHz, c2Rate: c2Rate, sampleLoop: sampleLoop };
		} );
	}
	/* STMIK's song initializer preserves these fields while resetting voices. */
	this.getStmikRetainedState = function() {
		return this.stmikCompatibility ? channels.map( function( channel ) {
			return channel.getStmikRetainedState();
		} ) : null;
	}
	/* Return a String representing the version of the replay. */
	this.getVersion = function() {
		return "20260303 (c)2026 mumart@gmail.com";
	}
	/* Return the sampling rate of playback. */
	this.getSamplingRate = function() {
		return samplingRate;
	}
	/* Return the sample-oscillator scale. Tracker timing is independent. */
	this.getPitchScale = function() {
		return pitchScale;
	}
	/* Return the fixed tracker-tick schedule, or null for module tempo timing. */
	this.getTickClock = function() {
		return tickClockNumerator == 0n ? null : {
			numerator: tickClockNumerator.toString(),
			denominator: tickClockDenominator.toString()
		};
	}
	/* Set the sampling rate of playback.
	   This can be used with Module.c2Rate to adjust the tempo and pitch.*/
	this.setSamplingRate = function( rate ) {
		if( rate < 8000 || rate > 128000 ) {
			throw "Unsupported sampling rate!";
		}
		samplingRate = rate;
	}
	/* Enable or disable the linear interpolation filter. */
	this.setInterpolation = function( interp ) {
		interpolation = interp;
	}
	/* Returns true if the specified channel is muted. */
	this.isMuted = function( channel ) {
		if( channel >= 0 && channel < module.numChannels ) {
			return muted[ channel ];
		} else {
			return false;
		}
	}
	/* Mute or unmute the specified channel.
	   If channel is negative, mute or unmute all channels. */
	this.setMuted = function( channel, mute ) {
		mute = mute ? true : false;
		if( channel < 0 ) {
			for( var idx = 0; idx < module.numChannels; idx++ ) {
				muted[ idx ] = mute;
			}
		} else if( channel < module.numChannels ) {
			muted[ channel ] = mute;
		}
	}
	/* Get the current row position. */
	this.getRow = function() {
		return row;
	}
	/* Get the current pattern position in the sequence. */
	this.getSequencePos = function() {
		return seqPos;
	}
	/* Set the pattern in the sequence to play.
	   The tempo is reset to the default. */
	this.setSequencePos = function( pos ) {
		stmikRefreshBound = 1;
		stmikPCMUsed = stmikSequencerOnly = false;
		if( pos >= module.sequenceLength ) {
			pos = 0;
		}
		breakSeqPos = pos;
		nextRow = 0;
		tick = 1;
		this.globalVol = module.defaultGVol;
		speed = module.defaultSpeed > 0 ? module.defaultSpeed : 6;
		tempo = module.defaultTempo > 0 ? module.defaultTempo : 125;
		plCount = plChannel = -1;
		for( var idx = 0; idx < playCount.length; idx++ ) {
			var patIdx = module.sequence[ idx ];
			var numRows = ( patIdx < module.numPatterns ) ? module.patterns[ patIdx ].numRows : 0;
			playCount[ idx ] = new Int8Array( numRows );
		}
		for( var idx = 0; idx < module.numChannels; idx++ ) {
			channels[ idx ] = new IBXMChannel( this, idx, stmikInitialChannels && stmikInitialChannels[ idx ] );
		}
		for( var idx = 0; idx < 128; idx++ ) {
			rampBuf[ idx ] = 0;
		}
		mixIdx = mixLen = 0;
		tickClockPhase = 0n;
		tickSchedulePosition = -1;
		seqTick();
	}
	/* Returns the song duration in samples at the current sampling rate. */
	this.calculateSongDuration = function() {
		var duration = 0;
		this.setSequencePos( 0 );
		var songEnd = false;
		while( !songEnd ) {
			duration += nextTickLen();
			songEnd = seqTick();
		}
		this.setSequencePos( 0 );
		return duration;
	}
	/* Return the duration in samples from sequencePos until stop returns true.
	   The tick which advances the sequencer into the requested position is part
	   of the preceding segment and is therefore included in the duration.
	   stop is called after every sequencer tick with
	   ( sequencePos, row, previousSequencePos, previousRow, songEnd ). */
	this.calculateDurationUntil = function( sequencePos, stop ) {
		if( typeof stop != "function" ) throw "A stop predicate is required!";
		var duration = 0;
		this.setSequencePos( sequencePos );
		var previousSequencePos = seqPos;
		var previousRow = row;
		var maxTicks = 1048576;
		while( maxTicks-- > 0 ) {
			var tickLen = nextTickLen();
			duration += tickLen;
			var songEnd = seqTick();
			if( stop( seqPos, row, previousSequencePos, previousRow, songEnd ) ) {
				this.setSequencePos( sequencePos );
				return duration;
			}
			previousSequencePos = seqPos;
			previousRow = row;
		}
		this.setSequencePos( sequencePos );
		throw "Sequence duration limit exceeded!";
	}
	/* Seek to approximately the specified sample position.
	   The actual sample position reached is returned. */
	this.seek = function( samplePos ) {
		return this.seekFromSequencePos( 0, samplePos );
	}
	/* Seek from an arbitrary sequence position to approximately samplePos.
	   The actual sample position reached is returned. Fast-forwarding sequencer
	   ticks only has to update channel sample indices, but the final skipped tick
	   is mixed once so volumeRamp retains the same 64-frame tail continuous
	   playback would crossfade into the landing tick. Replaying the cheap
	   sequencer pass avoids mixing the whole song while keeping post-seek PCM
	   bit-exact at and immediately after every tick boundary. */
	this.seekFromSequencePos = function( sequencePos, samplePos ) {
		this.setSequencePos( sequencePos );
		var currentPos = 0;
		var previousTickPos = -1;
		var tickLen = nextTickLen();
		while( ( samplePos - currentPos ) >= tickLen ) {
			previousTickPos = currentPos;
			for( var idx = 0; idx < module.numChannels; idx++ ) {
				channels[ idx ].updateSampleIdx( tickLen * 2, samplingRate * 2 );
			}
			currentPos += tickLen;
			seqTick();
			tickLen = nextTickLen();
		}
		var reached = currentPos;
		if( previousTickPos >= 0 ) {
			/* Reconstruct only the tail feeding the landing tick. The first pass
			   found its predecessor despite tempo changes; the second pass restores
			   that predecessor's exact channel/sequencer state without resampling. */
			this.setSequencePos( sequencePos );
			currentPos = 0;
			tickLen = nextTickLen();
			while( currentPos < previousTickPos ) {
				for( var idx = 0; idx < module.numChannels; idx++ ) {
					channels[ idx ].updateSampleIdx( tickLen * 2, samplingRate * 2 );
				}
				currentPos += tickLen;
				seqTick();
				tickLen = nextTickLen();
			}
			mixLen = mixAudio();
			mixIdx = mixLen;
		}
		return reached;
	}
	/* Seek to the specified position and row in the sequence. */
	this.seekSequencePos = function( sequencePos, sequenceRow ) {
		this.setSequencePos( 0 );
		if( sequencePos < 0 || sequencePos >= module.sequenceLength ) {
			sequencePos = 0;
		}
		if( sequenceRow >= module.patterns[ module.sequence[ sequencePos ] ].numRows ) {
			sequenceRow = 0;
		}
		while( seqPos < sequencePos || row < sequenceRow ) {
			var tickLen = nextTickLen();
			for( var idx = 0; idx < module.numChannels; idx++ ) {
				channels[ idx ].updateSampleIdx( tickLen * 2, samplingRate * 2 );
			}
			if( seqTick() ) { /* Song end reached.*/
				this.setSequencePos( sequencePos );
				return;
			}
		}
	}
	/* Write count floating-point stereo samples into the specified buffers. */
	this.getAudio = function( leftBuf, rightBuf, count ) {
		var outIdx = 0;
		while( outIdx < count ) {
			if( mixIdx >= mixLen ) {
				mixLen = mixAudio();
				mixIdx = 0;
			}
			var remain = mixLen - mixIdx;
			if( ( outIdx + remain ) > count ) {
				remain = count - outIdx;
			}
			for( var end = outIdx + remain; outIdx < end; outIdx++, mixIdx++ ) {
				leftBuf[ outIdx ] = mixBuf[ mixIdx * 2 ];
				rightBuf[ outIdx ] = mixBuf[ mixIdx * 2 + 1 ];
			}
		}
	}
	var mixAudio = function() {
		if( stmikSequencerOnly ) throw new Error( "Reset before switching from sequencer-only stepping to mixed PCM!" );
		stmikPCMUsed = true;
		/* Generate audio. The number of samples produced is returned.*/
		var tickLen = nextTickLen();
		for( var idx = 0, end = ( tickLen + 65 ) * 4; idx < end; idx++ ) {
			/* Clear mix buffer.*/
			mixBuf[ idx ] = 0;
		}
		for( var idx = 0; idx < module.numChannels; idx++ ) {
			/* Resample and mix each channel.*/
			var chan = channels[ idx ];
			if( !muted[ idx ] ) {
				chan.resample( mixBuf, 0, ( tickLen + 65 ) * 2, samplingRate * 2, interpolation );
			}
			chan.updateSampleIdx( tickLen * 2, samplingRate * 2 );
		}
		downsample( mixBuf, tickLen + 64 );
		volumeRamp( tickLen );
		/* Update the sequencer.*/
		seqTick();
		return tickLen;
	}
	var calculateTickLen = function( tempo, sampleRate ) {
		return ( ( sampleRate * 5 ) / ( tempo * 2 ) ) | 0;
	}
	var nextTickLen = function() {
		if( tickSchedule ) {
			if( tickSchedulePosition >= tickSchedule.length ) {
				throw new RangeError( "Observed tracker schedule is exhausted!" );
			}
			return tickSchedule[ tickSchedulePosition ];
		}
		if( tickClockNumerator == 0n ) return calculateTickLen( tempo, samplingRate );
		tickClockPhase += tickClockNumerator;
		var length = tickClockPhase / tickClockDenominator;
		tickClockPhase -= length * tickClockDenominator;
		return Number( length );
	}
	var volumeRamp = function( tickLen ) {
		var rampRate = 2048 / samplingRate;
		for( var idx = 0, a1 = 0; a1 < 1; idx += 2, a1 += rampRate ) {
			var a2 = 1 - a1;
			mixBuf[ idx     ] = mixBuf[ idx     ] * a1 + rampBuf[ idx     ] * a2;
			mixBuf[ idx + 1 ] = mixBuf[ idx + 1 ] * a1 + rampBuf[ idx + 1 ] * a2;
		}
		rampBuf.set( mixBuf.subarray( tickLen * 2, ( tickLen + 64 ) * 2 ) );
	}
	var downsample = function( buf, count ) {
		/* 2:1 downsampling with simple but effective anti-aliasing.*/
		/* Buf must contain count * 2 + 1 stereo samples.*/
		var outLen = count * 2;
		for( var inIdx = 0, outIdx = 0; outIdx < outLen; inIdx += 4, outIdx += 2 ) {
			buf[ outIdx     ] = buf[ inIdx     ] * 0.25 + buf[ inIdx + 2 ] * 0.5 + buf[ inIdx + 4 ] * 0.25;
			buf[ outIdx + 1 ] = buf[ inIdx + 1 ] * 0.25 + buf[ inIdx + 3 ] * 0.5 + buf[ inIdx + 5 ] * 0.25;
		}
	}
	var seqTick = function() {
		if( stmikGusSamples ) channels.forEach( function( channel ) { channel.beginStmikTick(); } );
		// Observed schedules are indexed by sequencer state, not by calls to
		// nextTickLen: seek peeks at tick lengths before mixing the landing tick.
		tickSchedulePosition++;
		if( tickGlobalVolumes && tickSchedulePosition < tickGlobalVolumes.length ) {
			var previousGlobalVolume = instance.globalVol;
			instance.globalVol = tickGlobalVolumes[ tickSchedulePosition ];
			if( stmikGusSamples && instance.globalVol != previousGlobalVolume ) {
				channels.forEach( function( channel, index ) {
					if( stmikPhysicalChannels[ index ] < stmikRefreshBound ) channel.refreshStmikMasterVolume();
				} );
			}
		}
		if( --tick <= 0 ) {
			tick = speed;
			seqRow();
		} else {
			/* ST3 repeats first-tick effect semantics on each pass through an
			   SEx-delayed row. A normal row never reaches a positive multiple
			   of speed here, so this remains isolated to delayed S3M rows. */
			var firstTick = module.isS3M && ( tick % speed ) == 0;
			for( var idx = 0; idx < module.numChannels; idx++ ) {
				channels[ idx ].tick( firstTick );
			}
		}
		return playCount[ seqPos ][ row ] > 1;
	}
	var seqRow = function() {
		var patternDelay = -1;
		if( nextRow < 0 ) {
			breakSeqPos = seqPos + 1;
			nextRow = 0;
		}
		if( breakSeqPos >= 0 ) {
			if( breakSeqPos >= module.sequenceLength ) {
				breakSeqPos = nextRow = 0;
			}
			/* Upstream treats every out-of-range order as ST3's `++` skip
			   marker (0xFE). ST3/STMIK also define 0xFF (`--`) as end-of-song,
			   which would stop here instead of skipping. Left as vendored:
			   loadS3M already trims trailing 0xFF entries (see sequenceLength
			   below), and no Second Reality playback program ever reaches an
			   interior one. MUSIC0 keeps 0xFF at orders 16, 17, 64 and 69, and
			   tracing all six programs shows this loop only ever skips 0xFE:
			   the intro is cut inside order 14 and never enters 15; the finale
			   and hidden routes leave order 63 by its B21 jump to 33 without
			   touching 64; the hidden route runs 70..77 -> 25 without touching
			   69. MUSIC1 has no interior 0xFF at all. */
			while( module.sequence[ breakSeqPos ] >= module.numPatterns ) {
				breakSeqPos++;
				if( breakSeqPos >= module.sequenceLength ) {
					breakSeqPos = nextRow = 0;
				}
			}
			seqPos = breakSeqPos;
			for( var idx = 0; idx < module.numChannels; idx++ ) {
				channels[ idx ].plRow = 0;
			}
			breakSeqPos = -1;
		}
		var pattern = module.patterns[ module.sequence[ seqPos ] ];
		row = nextRow;
		if( row >= pattern.numRows ) row = 0;
		var count = playCount[ seqPos ][ row ];
		if( plCount < 0 && count < 127 ) {
			playCount[ seqPos ][ row ] = count + 1;
		}
		nextRow = row + 1;
		if( nextRow >= pattern.numRows ) {
			nextRow = -1;
		}
		var noteIdx = row * module.numChannels;
		if( stmikGusSamples ) {
			for( var physical of pattern.s3mPhysicalTokenOrder[ row ] ) {
				if( physical > stmikRefreshBound ) stmikRefreshBound = physical + 1;
			}
		}
		for( var chanIdx = 0; chanIdx < module.numChannels; chanIdx++ ) {
			var channel = channels[ chanIdx ];
			pattern.getNote( noteIdx + chanIdx, note );
			if( note.effect == 0xE ) {
				note.effect = 0x70 | ( note.param >> 4 );
				note.param &= 0xF;
			}
			if( note.effect == 0x93 ) {
				note.effect = 0xF0 | ( note.param >> 4 );
				note.param &= 0xF;
			}
			if( note.effect == 0 && note.param > 0 ) note.effect = 0x8A;
			channel.row( note );
			switch( note.effect ) {
				case 0x81: /* Set Speed. */
					if( note.param > 0 )
						tick = speed = note.param;
					break;
				case 0xB: case 0x82: /* Pattern Jump.*/
					if( plCount < 0 ) {
						breakSeqPos = note.param;
						nextRow = 0;
					}
					break;
				case 0xD: case 0x83: /* Pattern Break.*/
					if( plCount < 0 ) {
						if( breakSeqPos < 0 )
							breakSeqPos = seqPos + 1;
						nextRow = ( note.param >> 4 ) * 10 + ( note.param & 0xF );
					}
					break;
				case 0xF: /* Set Speed/Tempo.*/
					if( note.param > 0 ) {
						if( note.param < 32 )
							tick = speed = note.param;
						else
							tempo = note.param;
					}
					break;
				case 0x94: /* Set Tempo.*/
					if( note.param > 32 )
						tempo = note.param;
					break;
				case 0x76: case 0xFB : /* Pattern Loop.*/
					if( note.param == 0 ) /* Set loop marker on this channel. */
						channel.plRow = row;
					if( channel.plRow < row && breakSeqPos < 0 ) { /* Marker valid. */
						if( plCount < 0 ) { /* Not already looping, begin. */
							plCount = note.param;
							plChannel = chanIdx;
						}
						if( plChannel == chanIdx ) { /* Next Loop.*/
							if( plCount == 0 ) { /* Loop finished. */
								/* Invalidate current marker. */
								channel.plRow = row + 1;
							} else { /* Loop. */
								nextRow = channel.plRow;
							}
							plCount--;
						}
					}
					break;
				case 0x7E: case 0xFE: /* Pattern Delay.*/
					/* Apply this after every channel has processed the row. S3M
					   global commands are independent of channel order, and a
					   later Axx command must not erase an earlier SEx command. */
					patternDelay = note.param;
					break;
			}
		}
		if( patternDelay >= 0 ) tick = speed + speed * patternDelay;
	}
	var interpolation = true;
	var pitchScale = 1;
	var tickClockNumerator = 0n, tickClockDenominator = 1n, tickClockPhase = 0n;
	var tickSchedule = null, tickSchedulePosition = -1, tickGlobalVolumes = null;
	if( options.tickFrames ) {
		if( !Array.isArray( options.tickFrames ) && !( options.tickFrames instanceof Uint32Array ) ) {
			throw new TypeError( "Observed tracker ticks must be an array of sample lengths!" );
		}
		var maxObservedTick = calculateTickLen( 32, 128000 );
		if( options.tickFrames.length == 0 || Array.from( options.tickFrames ).some(
			length => !Number.isSafeInteger( length ) || length < 1 || length > maxObservedTick
		) ) throw new RangeError( "Observed tracker tick length is outside the supported range!" );
		tickSchedule = Uint32Array.from( options.tickFrames );
	}
	if( options.tickGlobalVolumes ) {
		if( !tickSchedule || options.tickGlobalVolumes.length != tickSchedule.length ||
			Array.from( options.tickGlobalVolumes ).some( volume => !Number.isInteger( volume ) || volume < 0 || volume > 64 ) ) {
			throw new RangeError( "Observed global volumes must match the tick schedule!" );
		}
		tickGlobalVolumes = Uint8Array.from( options.tickGlobalVolumes );
	}
	if( options.pitchScale ) {
		var pitchNumerator = positiveRationalTerm(
			options.pitchScale.numerator, "Pitch-scale numerator"
		);
		var pitchDenominator = positiveRationalTerm(
			options.pitchScale.denominator, "Pitch-scale denominator"
		);
		pitchScale = Number( pitchNumerator ) / Number( pitchDenominator );
		if( !Number.isFinite( pitchScale ) || pitchScale <= 0 ) {
			throw new RangeError( "Pitch scale is outside the supported range!" );
		}
	}
	if( options.tickClock ) {
		tickClockNumerator = positiveRationalTerm(
			options.tickClock.numerator, "Tick-clock numerator"
		);
		tickClockDenominator = positiveRationalTerm(
			options.tickClock.denominator, "Tick-clock denominator"
		);
		var maximumTickLength = BigInt( calculateTickLen( 32, 128000 ) );
		if( tickClockNumerator < tickClockDenominator ||
			tickClockNumerator / tickClockDenominator > maximumTickLength ) {
			throw new RangeError( "Tick clock is outside the supported range!" );
		}
	}
	var rampBuf = new Float32Array( 64 * 2 );
	var mixBuf = new Float32Array( ( calculateTickLen( 32, 128000 ) + 65 ) * 4 );
	var mixIdx = 0, mixLen = 0;
	var seqPos = 0, breakSeqPos = 0, row = 0, nextRow = 0, tick = 0;
	var speed = 0, tempo = 0, plCount = 0, plChannel = 0;
	var playCount = new Array( module.sequenceLength );
	var channels = new Array( module.numChannels );
	var muted = new Array( module.numChannels );
	var note = new IBXMNote();
	this.module = module;
	this.stmikCompatibility = options.stmikCompatibility === true;
	this.globalVol = 0;
	this.setSamplingRate( samplingRate );
	this.setSequencePos( 0 );
}

function IBXMChannel( replay, id, initialStmikState ) {
	var sineTable = new Int16Array([
		   0,  24,  49,  74,  97, 120, 141, 161, 180, 197, 212, 224, 235, 244, 250, 253,
		 255, 253, 250, 244, 235, 224, 212, 197, 180, 161, 141, 120,  97,  74,  49,  24
	]);
	var instrument = new IBXMInstrument();
	var sample = instrument.samples[ 0 ];
	var keyOn = false;
	var noteKey = 0, noteIns = 0, noteVol = 0, noteEffect = 0, noteParam = 0;
	var sampleOffset = 0, sampleIdx = 0, freq = 0, ampl = 0, pann = 0;
	var volume = initialStmikState ? initialStmikState.volume : 0, panning = replay.module.defaultPanning[ id ];
	// STMIK clamps instrument, explicit and sliding channel volume to 63.
	var volumeLimit = replay.stmikCompatibility ? 63 : 64;
	var fadeOutVol = 0, volEnvTick = 0, panEnvTick = 0;
	var period = 0, portaPeriod = 0, retrigCount = 0, fxCount = 0, autoVibratoCount = 0;
	var portaUpParam = 0, portaDownParam = 0, tonePortaParam = 0, offsetParam = 0;
	var stmikLastEffectParam = 0;
	// Source aspd is distinct from base period and portamento target. The
	// frequency register survives a zero-period stop; playback speed does not.
	var stmikCurrentPeriod = 0, stmikSpeed = 0;
	var stmikSourceFrequency = initialStmikState ? initialStmikState.sourceFrequencyHz : 0;
	var stmikC2Rate = initialStmikState ? initialStmikState.c2Rate : 0;
	var stmikLastKey = 0, stmikTickInRow = 0;
	var stmikInstrumentSelected = false, stmikSampleAvailable = false;
	var stmikChannelActive = false, stmikSilentRows = initialStmikState ? initialStmikState.silentRows : 0;
	var stmikDirty = false, stmikResetPositionCache = false, stmikMixedVolume = 0;
	var stmikCommandPosition = 0, stmikSampleEnd = 0, stmikSampleBase = 0;
	var stmikSampleOffset = 0;
	var stmikSampleLoop = initialStmikState ? initialStmikState.sampleLoop : 0;
	this.beginStmikTick = function() { stmikDirty = stmikResetPositionCache = false; }
	this.getStmikDriverInputs = function() {
		return { dirty: stmikDirty, resetPositionCache: stmikResetPositionCache,
			mixedVolume: stmikMixedVolume, commandPosition: stmikCommandPosition,
			sampleEnd: stmikSampleEnd, sampleLoop: stmikSampleLoop, sampleBase: stmikSampleBase, speed: stmikSpeed };
	}
	var stmikRefreshVolume = function() {
		if( replay.stmikGusSamples ) {
			stmikDirty = true;
			stmikMixedVolume = ( volume * replay.globalVol * 4 >> 8 ) & 255;
		}
	}
	this.refreshStmikMasterVolume = function() {
		if( stmikChannelActive ) {
			stmikDirty = true;
			stmikRefreshVolume();
		}
	}
	this.getStmikRetainedState = function() {
		return { volume: volume, silentRows: stmikSilentRows, sourceFrequencyHz: stmikSourceFrequency, c2Rate: stmikC2Rate,
			sampleLoop: stmikSampleLoop };
	}
	var finePortaUpParam = 0, finePortaDownParam = 0, extraFinePortaParam = 0;
	var arpeggioParam = 0, vslideParam = 0, globalVslideParam = 0, panningSlideParam = 0;
	var fineVslideUpParam = 0, fineVslideDownParam = 0;
	var retrigVolume = 0, retrigTicks = 0, tremorOnTicks = 0, tremorOffTicks = 0;
	var vibratoType = 0, vibratoPhase = 0, vibratoSpeed = 0, vibratoDepth = 0;
	var tremoloType = 0, tremoloPhase = 0, tremoloSpeed = 0, tremoloDepth = 0;
	var tremoloAdd = 0, vibratoAdd = 0, arpeggioAdd = 0;
	var randomSeed = ( id + 1 ) * 0xABCDEF;
	this.plRow = 0;
	this.resample = function( outBuf, offset, count, sampleRate, interpolate ) {
		if( ampl <= 0 ) return;
		var lGain = ampl * ( 1 - pann ) / 32768;
		var rGain = ampl * pann / 32768;
		var samIdx = sampleIdx;
		var step = freq * replay.getPitchScale() / sampleRate;
		var loopLen = sample.loopLength;
		var loopEnd = sample.loopStart + loopLen;
		var sampleData = sample.sampleData;
		var outIdx = offset * 2;
		var outEnd = ( offset + count ) * 2;
		if( interpolate ) {
			while( outIdx < outEnd ) {
				if( samIdx >= loopEnd ) {
					if( loopLen <= 1 ) break;
					while( samIdx >= loopEnd ) samIdx -= loopLen;
				}
				var x = samIdx | 0;
				var c = sampleData[ x ];
				var m = sampleData[ x + 1 ] - c;
				var y = ( m * ( samIdx - x ) ) + c;
				outBuf[ outIdx++ ] += y * lGain;
				outBuf[ outIdx++ ] += y * rGain;
				samIdx += step;
			}
		} else {
			while( outIdx < outEnd ) {
				if( samIdx >= loopEnd ) {
					if( loopLen <= 1 ) break;
					while( samIdx >= loopEnd ) samIdx -= loopLen;
				}
				var y = sampleData[ samIdx | 0 ];
				outBuf[ outIdx++ ] += y * lGain;
				outBuf[ outIdx++ ] += y * rGain;
				samIdx += step;
			}
		}
	}
	this.updateSampleIdx = function( count, sampleRate ) {
		sampleIdx += ( freq * replay.getPitchScale() / sampleRate ) * count;
		if( sampleIdx > sample.loopStart ) {
			if( sample.loopLength > 1 ) {
				sampleIdx = sample.loopStart + ( sampleIdx - sample.loopStart ) % sample.loopLength;
			} else {
				sampleIdx = sample.loopStart;
			}
		}
	}
	var stmikSetCurrentPeriod = function( value ) {
		if( replay.stmikGusSamples ) stmikDirty = true;
		// 582B clamps the frequency divisor, not these stored 16-bit words.
		stmikCurrentPeriod = value & 0xFFFF;
		if( stmikCurrentPeriod == 0 ) stmikSpeed = 0;
		else {
			stmikSourceFrequency = Math.floor( 14317056 / Math.max( 64, Math.min( 32767, stmikCurrentPeriod ) ) );
			stmikSpeed = Math.floor( stmikSourceFrequency * 65536 / 38587 );
		}
	}
	var stmikRowPitch = function() {
		// 3D0C/3D21 restore base only for an empty effect or standalone D.
		// Other commands may leave the last modulation in the current word.
		if( noteEffect == 0 || noteEffect == 0x84 ) {
			if( stmikCurrentPeriod != period ) stmikSetCurrentPeriod( period );
		} else if( noteEffect != 0x88 && noteEffect != 0x8B && noteEffect != 0x92 ) vibratoPhase |= 0x80;
	}
	var stmikSlide = function( param, direction ) {
		if( period == 0 ) return;
		var delta;
		if( fxCount > 0 ) {
			if( param >= 0xE0 ) return;
			delta = param * 4;
		} else {
			if( param <= 0xE0 ) return;
			delta = param & 15;
			if( param > 0xF0 ) delta *= 4;
		}
		delta *= direction;
		period = ( period + delta ) & 0xFFFF;
		stmikSetCurrentPeriod( stmikCurrentPeriod + delta );
	}
	var stmikArpeggio = function() {
		var param = noteParam || stmikLastEffectParam;
		var step = stmikTickInRow % 3;
		var key = stmikLastKey - 1 + ( step == 1 ? param >> 4 : step == 2 ? param & 15 : 0 );
		var raw = IBXM_STMIK_NOTE_PERIODS[ key % 12 ] >> ( key / 12 | 0 );
		stmikSetCurrentPeriod( stmikC2Rate > 0 ? Math.min( 32767, Math.floor( raw * 8363 / stmikC2Rate ) ) : 32767 );
	}
	var stmikSkipRow = function() {
		if( !stmikChannelActive ) return true;
		/* Released STMIK 3C77 counts eligible row starts, including SEx
		   repeats. Packed tokens reactivate processing before this gate.
		   The byte counter deliberately wraps from zero to 255. */
		if( volume == 0 && noteKey == 0 && noteIns == 0 && noteVol == 0 ) {
			stmikSilentRows = ( stmikSilentRows - 1 ) & 0xFF;
			if( stmikSilentRows == 0 ) {
				stmikChannelActive = stmikSampleAvailable = false;
				if( replay.stmikGusSamples ) {
					stmikDirty = false;
					stmikSampleEnd = 0;
					stmikCommandPosition = ( stmikCommandPosition & 0xFFFF0000 ) | 0xFFFF;
				}
				// Do not stop or reset the oscillator: the original driver only
				// notices the cleared sample end on a later dirty update.
				return true;
			}
		} else stmikSilentRows = 3;
		return false;
	}
	this.row = function( note ) {
		stmikTickInRow = 0;
		if( replay.stmikCompatibility && ( note.s3mTokenPresent ??
			Boolean( note.key || note.instrument || note.volume || note.effect || note.param ) ) ) {
			stmikChannelActive = true;
			if( replay.stmikGusSamples ) stmikDirty = false; // Packed-token used=1.
		}
		noteKey = note.key;
		noteIns = note.instrument;
		noteVol = note.volume;
		noteEffect = note.effect;
		noteParam = note.param;
		retrigCount++;
		vibratoAdd = tremoloAdd = arpeggioAdd = fxCount = 0;
		if( !( ( noteEffect == 0x7D || noteEffect == 0xFD ) && noteParam > 0 ) ) {
			/* Not note delay.*/
			trigger();
		}
		if( replay.stmikCompatibility && stmikSkipRow() ) return;
		if( replay.stmikGusSamples && noteEffect != 0 ) stmikDirty = true;
		var effectParam = noteParam;
		if( replay.stmikCompatibility ) {
			/* Released STMIK 3CB3 stores every nonzero effect parameter at
			   channel+39. E/F and D/K/L reuse it for zero parameters; G has
			   separate memory. The store precedes even the effect-zero check;
			   retain the raw S3M byte independently of normalized commands. */
			var rawParam = note.s3mEffectParam;
			if( rawParam == null ) rawParam = noteEffect >= 0xF0
				? ( ( noteEffect & 0xF ) << 4 ) | noteParam : noteParam;
			if( rawParam > 0 ) stmikLastEffectParam = rawParam;
			if( effectParam == 0 && ( noteEffect == 0x84 || noteEffect == 0x85 ||
				noteEffect == 0x86 || noteEffect == 0x8B || noteEffect == 0x8C ) ) {
				effectParam = stmikLastEffectParam;
			}
			stmikRowPitch();
		}
		switch( noteEffect ) {
			case 0x01: case 0x86: /* Porta Up. */
				if( effectParam > 0 ) portaUpParam = effectParam;
				portamentoUp( portaUpParam );
				break;
			case 0x02: case 0x85: /* Porta Down. */
				if( effectParam > 0 ) portaDownParam = effectParam;
				portamentoDown( portaDownParam );
				break;
			case 0x03: case 0x87: /* Tone Porta. */
				if( !replay.stmikCompatibility && noteParam > 0 ) tonePortaParam = noteParam;
				break;
			case 0x04: case 0x88: /* Vibrato. */
				if( replay.stmikCompatibility ) break;
				if( ( noteParam >> 4 ) > 0 ) vibratoSpeed = noteParam >> 4;
				if( ( noteParam & 0xF ) > 0 ) vibratoDepth = noteParam & 0xF;
				vibrato( false );
				break;
			case 0x05: case 0x8C: /* Tone Porta + Vol Slide. */
				if( effectParam > 0 ) vslideParam = effectParam;
				/* STMIK's tick-zero L dispatch is RET; its slide starts later. */
				if( !replay.stmikCompatibility || noteEffect != 0x8C ) volumeSlide();
				break;
			case 0x06: case 0x8B: /* Vibrato + Vol Slide. */
				if( effectParam > 0 ) vslideParam = effectParam;
				if( !replay.stmikCompatibility ) vibrato( false );
				/* K shares the tick-zero RET, even with fast standalone D slides. */
				if( !replay.stmikCompatibility || noteEffect != 0x8B ) volumeSlide();
				break;
			case 0x07: case 0x92: /* Tremolo. */
				if( ( noteParam >> 4 ) > 0 ) tremoloSpeed = noteParam >> 4;
				if( ( noteParam & 0xF ) > 0 ) tremoloDepth = noteParam & 0xF;
				tremolo();
				break;
			case 0x08: /* Set Panning.*/
				panning = noteParam & 0xFF;
				break;
			case 0x0A: /* Vol Slide. */
				if( noteParam > 0 ) vslideParam = noteParam;
				volumeSlide();
				break;
			case 0x84: /* S3M Vol Slide. */
				if( effectParam > 0 ) vslideParam = effectParam;
				volumeSlide( true );
				break;
			case 0x0C: /* Set Volume. */
				volume = noteParam >= volumeLimit ? volumeLimit : noteParam & 0x3F;
				break;
			case 0x10: case 0x96: /* Set Global Volume. */
				replay.globalVol = noteParam >= 64 ? 64 : noteParam & 0x3F;
				break;
			case 0x11: /* Global Volume Slide. */
				if( noteParam > 0 ) globalVslideParam = noteParam;
				break;
			case 0x14: /* Key Off. */
				keyOn = false;
				break;
			case 0x15: /* Set Envelope Tick. */
				volEnvTick = panEnvTick = noteParam & 0xFF;
				break;
			case 0x19: /* Panning Slide. */
				if( noteParam > 0 ) panningSlideParam = noteParam;
				break;
			case 0x1B: case 0x91: /* Retrig + Vol Slide. */
				if( ( noteParam >> 4 ) > 0 ) retrigVolume = noteParam >> 4;
				if( ( noteParam & 0xF ) > 0 ) retrigTicks = noteParam & 0xF;
				retrigVolSlide();
				break;
			case 0x1D: case 0x89: /* Tremor. */
				if( ( noteParam >> 4 ) > 0 ) tremorOnTicks = noteParam >> 4;
				if( ( noteParam & 0xF ) > 0 ) tremorOffTicks = noteParam & 0xF;
				tremor();
				break;
			case 0x21: /* Extra Fine Porta. */
				if( noteParam > 0 ) extraFinePortaParam = noteParam;
				switch( extraFinePortaParam & 0xF0 ) {
					case 0x10:
						portamentoUp( 0xE0 | ( extraFinePortaParam & 0xF ) );
						break;
					case 0x20:
						portamentoDown( 0xE0 | ( extraFinePortaParam & 0xF ) );
						break;
				}
				break;
			case 0x71: /* Fine Porta Up. */
				if( noteParam > 0 ) finePortaUpParam = noteParam;
				portamentoUp( 0xF0 | ( finePortaUpParam & 0xF ) );
				break;
			case 0x72: /* Fine Porta Down. */
				if( noteParam > 0 ) finePortaDownParam = noteParam;
				portamentoDown( 0xF0 | ( finePortaDownParam & 0xF ) );
				break;
			case 0x74: case 0xF3: /* Set Vibrato Waveform. */
				if( noteParam < 8 ) vibratoType = noteParam;
				break;
			case 0x77: case 0xF4: /* Set Tremolo Waveform. */
				if( noteParam < 8 ) tremoloType = noteParam;
				break;
			case 0x7A: /* Fine Vol Slide Up. */
				if( noteParam > 0 ) fineVslideUpParam = noteParam;
				volume += fineVslideUpParam;
				if( volume > volumeLimit ) volume = volumeLimit;
				break;
			case 0x7B: /* Fine Vol Slide Down. */
				if( noteParam > 0 ) fineVslideDownParam = noteParam;
				volume -= fineVslideDownParam;
				if( volume < 0 ) volume = 0;
				break;
			case 0x7C: case 0xFC: /* Note Cut. */
				if( noteParam <= 0 ) volume = 0;
				break;
			case 0x8A: /* Arpeggio. */
				if( replay.stmikCompatibility ) { stmikArpeggio(); break; }
				if( noteParam > 0 ) arpeggioParam = noteParam;
				break;
			case 0x95: /* Fine Vibrato.*/
				if( ( noteParam >> 4 ) > 0 ) vibratoSpeed = noteParam >> 4;
				if( ( noteParam & 0xF ) > 0 ) vibratoDepth = noteParam & 0xF;
				vibrato( true );
				break;
			case 0xF8: /* Set Panning. */
				panning = noteParam * 17;
				break;
		}
		autoVibrato();
		calculateFrequency();
		calculateAmplitude();
		updateEnvelopes();
	}
	this.tick = function( firstTick ) {
		stmikTickInRow = firstTick ? 0 : stmikTickInRow + 1;
		if( replay.stmikCompatibility && ( !stmikChannelActive ||
			( firstTick && stmikSkipRow() ) ) ) return;
		if( replay.stmikCompatibility && firstTick ) stmikRowPitch();
		if( replay.stmikGusSamples && noteEffect != 0 ) stmikDirty = true;
		vibratoAdd = 0;
		if( firstTick ) {
			fxCount = 0;
		} else {
			fxCount++;
		}
		retrigCount++;
		if( !( noteEffect == 0x7D && fxCount <= noteParam ) ) {
			switch( noteVol & 0xF0 ) {
				case 0x60: /* Vol Slide Down.*/
					volume -= noteVol & 0xF;
					if( volume < 0 ) volume = 0;
					break;
				case 0x70: /* Vol Slide Up.*/
					volume += noteVol & 0xF;
					if( volume > volumeLimit ) volume = volumeLimit;
					break;
				case 0xB0: /* Vibrato.*/
					vibratoPhase += vibratoSpeed;
					vibrato( false );
					break;
				case 0xD0: /* Pan Slide Left.*/
					panning -= noteVol & 0xF;
					if( panning < 0 ) panning = 0;
					break;
				case 0xE0: /* Pan Slide Right.*/
					panning += noteVol & 0xF;
					if( panning > 255 ) panning = 255;
					break;
				case 0xF0: /* Tone Porta.*/
					tonePortamento();
					break;
			}
		}
		switch( noteEffect ) {
			case 0x01: case 0x86: /* Porta Up. */
				portamentoUp( portaUpParam );
				break;
			case 0x02: case 0x85: /* Porta Down. */
				portamentoDown( portaDownParam );
				break;
			case 0x03: case 0x87: /* Tone Porta. */
				if( !firstTick ) tonePortamento();
				break;
			case 0x04: case 0x88: /* Vibrato. */
				if( replay.stmikCompatibility && firstTick ) break;
				if( !replay.stmikCompatibility && !firstTick ) vibratoPhase += vibratoSpeed;
				vibrato( false );
				break;
			case 0x05: case 0x8C: /* Tone Porta + Vol Slide. */
				if( !firstTick ) {
					tonePortamento();
					volumeSlide();
				}
				break;
			case 0x06: case 0x8B: /* Vibrato + Vol Slide. */
				if( replay.stmikCompatibility && firstTick ) break;
				if( !replay.stmikCompatibility && !firstTick ) vibratoPhase += vibratoSpeed;
				vibrato( false );
				if( !firstTick ) volumeSlide();
				break;
			case 0x07: case 0x92: /* Tremolo. */
				if( !firstTick ) tremoloPhase += tremoloSpeed;
				tremolo();
				break;
			case 0x0A: /* Vol Slide. */
				volumeSlide();
				break;
			case 0x84: /* S3M Vol Slide. */
				volumeSlide( true );
				break;
			case 0x11: /* Global Volume Slide. */
				replay.globalVol += ( globalVslideParam >> 4 ) - ( globalVslideParam & 0xF );
				if( replay.globalVol < 0 ) replay.globalVol = 0;
				if( replay.globalVol > 64 ) replay.globalVol = 64;
				break;
			case 0x19: /* Panning Slide. */
				panning += ( panningSlideParam >> 4 ) - ( panningSlideParam & 0xF );
				if( panning < 0 ) panning = 0;
				if( panning > 255 ) panning = 255;
				break;
			case 0x1B: case 0x91: /* Retrig + Vol Slide. */
				retrigVolSlide();
				break;
			case 0x1D: case 0x89: /* Tremor. */
				tremor();
				break;
			case 0x79: /* Retrig. */
				if( fxCount >= noteParam ) {
					fxCount = 0;
					sampleIdx = 0;
				}
				break;
			case 0x7C: case 0xFC: /* Note Cut. */
				if( noteParam == fxCount ) volume = 0;
				break;
			case 0x7D: case 0xFD: /* Note Delay. */
				if( noteParam == fxCount ) {
					if( replay.stmikGusSamples ) stmikDirty = true; // 475E: used=81h.
					trigger();
				}
				break;
			case 0x8A: /* Arpeggio. */
				if( replay.stmikCompatibility ) { stmikArpeggio(); break; }
				if( fxCount > 2 ) fxCount = 0;
				if( fxCount == 0 ) arpeggioAdd = 0;
				if( fxCount == 1 ) arpeggioAdd = arpeggioParam >> 4;
				if( fxCount == 2 ) arpeggioAdd = arpeggioParam & 0xF;
				break;
			case 0x95: /* Fine Vibrato. */
				if( !firstTick ) vibratoPhase += vibratoSpeed;
				vibrato( true );
				break;
		}
		autoVibrato();
		calculateFrequency();
		calculateAmplitude();
		updateEnvelopes();
	}
	var updateEnvelopes = function() {
		if( instrument.volumeEnvelope.enabled ) {
			if( !keyOn ) {
				fadeOutVol -= instrument.volumeFadeOut;
				if( fadeOutVol < 0 ) fadeOutVol = 0;
			}
			volEnvTick = instrument.volumeEnvelope.nextTick( volEnvTick, keyOn );
		}
		if( instrument.panningEnvelope.enabled )
			panEnvTick = instrument.panningEnvelope.nextTick( panEnvTick, keyOn );
	}
	var autoVibrato = function() {
		var depth = instrument.vibratoDepth & 0x7F;
		if( depth > 0 ) {
			var sweep = instrument.vibratoSweep & 0x7F;
			var rate = instrument.vibratoRate & 0x7F;
			var type = instrument.vibratoType;
			if( autoVibratoCount < sweep ) depth = depth * autoVibratoCount / sweep;
			vibratoAdd += waveform( autoVibratoCount * rate >> 2, type + 4 ) * depth >> 8;
			autoVibratoCount++;
		}
	}
	var volumeSlide = function( s3mStandalone ) {
		var up = vslideParam >> 4;
		var down = vslideParam & 0xF;
		if( down == 0xF && up > 0 ) { /* Fine slide up.*/
			if( fxCount == 0 ) volume += up;
		} else if( up == 0xF && down > 0 ) { /* Fine slide down.*/
			if( fxCount == 0 ) volume -= down;
		} else if( s3mStandalone && up > 0 && down > 0 ) {
			/* ST3 Dxy with both nibbles set slides DOWN by y; it does not apply
			   MOD/XM's net up-down. Verified against an ST3-compatible reference:
			   D07 and DD7 render identical envelopes (silent within two rows)
			   while DD0 rises to full, so the down nibble takes priority rather
			   than the two cancelling. MUSIC0.S3M has exactly one such event --
			   DD7 on channel 3 at pattern 13 row 0, under the intro explosion,
			   where the net reading ramped a carried note to full volume instead
			   of fading it out. MUSIC1.S3M has none. */
			if( fxCount > 0 || replay.module.fastVolSlides ) volume -= down;
		} else if( fxCount > 0 || replay.module.fastVolSlides ||
			( s3mStandalone && ( ( up == 0 && down == 0xF ) || ( up == 0xF && down == 0 ) ) ) ) /* Normal.*/
			volume += up - down;
		if( volume > volumeLimit ) volume = volumeLimit;
		if( volume < 0 ) volume = 0;
		if( replay.stmikGusSamples && ( fxCount == 0 ||
			!( ( down == 0xF && up > 0 ) || ( up == 0xF && down > 0 ) ) ) ) stmikRefreshVolume();
	}
	var portamentoUp = function( param ) {
		if( replay.stmikCompatibility ) {
			stmikSlide( param, -1 );
			return;
		}
		switch( param & 0xF0 ) {
			case 0xE0: /* Extra-fine porta.*/
				if( fxCount == 0 ) period -= param & 0xF;
				break;
			case 0xF0: /* Fine porta.*/
				if( fxCount == 0 ) period -= ( param & 0xF ) << 2;
				break;
			default:/* Normal porta.*/
				if( fxCount > 0 ) period -= param << 2;
				break;
		}
		if( period < 0 ) period = 0;
	}
	var portamentoDown = function( param ) {
		if( replay.stmikCompatibility ) {
			stmikSlide( param, 1 );
			return;
		}
		if( period > 0 ) {
			switch( param & 0xF0 ) {
				case 0xE0: /* Extra-fine porta.*/
					if( fxCount == 0 ) period += param & 0xF;
					break;
				case 0xF0: /* Fine porta.*/
					if( fxCount == 0 ) period += ( param & 0xF ) << 2;
					break;
				default:/* Normal porta.*/
					if( fxCount > 0 ) period += param << 2;
					break;
			}
			if( period > 65535 ) period = 65535;
		}
	}
	var tonePortamento = function() {
		if( replay.stmikCompatibility ) {
			if( period == 0 ) return;
			if( noteEffect == 0x87 && noteParam > 0 ) tonePortaParam = noteParam;
			var current = stmikCurrentPeriod;
			if( current == portaPeriod ) return;
			var step = tonePortaParam * 4;
			period = current < portaPeriod ? Math.min( portaPeriod, ( current + step ) & 0xFFFF )
				: Math.max( portaPeriod, current - step );
			stmikSetCurrentPeriod( period );
			return;
		}
		if( period > 0 ) {
			if( period < portaPeriod ) {
				period += tonePortaParam << 2;
				if( period > portaPeriod ) period = portaPeriod;
			} else {
				period -= tonePortaParam << 2;
				if( period < portaPeriod ) period = portaPeriod;
			}
		}
	}
	var vibrato = function( fine ) {
		if( replay.stmikCompatibility ) {
			if( noteEffect == 0x88 ) {
				var param = noteParam || ( ( vibratoSpeed << 4 ) | vibratoDepth );
				if( !( param & 0xF0 ) ) param |= vibratoSpeed << 4;
				vibratoSpeed = param >> 4; vibratoDepth = param & 15;
			}
			if( period == 0 ) return;
			// Captured H/K use the default source sine table, reading the
			// current word-offset phase before advancing it by twice speed.
			var phase = vibratoPhase & 0x80 ? 0 : vibratoPhase;
			var value = sineTable[ ( phase >> 1 ) & 31 ];
			if( phase & 0x40 ) value = -value;
			stmikSetCurrentPeriod( period + ( value * vibratoDepth >> 5 ) );
			vibratoPhase = ( phase + vibratoSpeed * 2 ) & 0x7E;
			return;
		}
		vibratoAdd = waveform( vibratoPhase, vibratoType & 0x3 ) * vibratoDepth >> ( fine ? 7 : 5 );
	}
	var tremolo = function() {
		tremoloAdd = waveform( tremoloPhase, tremoloType & 0x3 ) * tremoloDepth >> 6;
	}
	var waveform = function( phase, type ) {
		var amplitude = 0;
		switch( type ) {
			default: /* Sine. */
				amplitude = sineTable[ phase & 0x1F ];
				if( ( phase & 0x20 ) > 0 ) amplitude = -amplitude;
				break;
			case 6: /* Saw Up.*/
				amplitude = ( ( ( phase + 0x20 ) & 0x3F ) << 3 ) - 255;
				break;
			case 1: case 7: /* Saw Down. */
				amplitude = 255 - ( ( ( phase + 0x20 ) & 0x3F ) << 3 );
				break;
			case 2: case 5: /* Square. */
				amplitude = ( phase & 0x20 ) > 0 ? 255 : -255;
				break;
			case 3: case 8: /* Random. */
				amplitude = ( randomSeed >> 20 ) - 255;
				randomSeed = ( randomSeed * 65 + 17 ) & 0x1FFFFFFF;
				break;
		}
		return amplitude;
	}
	var tremor = function() {
		if( retrigCount >= tremorOnTicks ) tremoloAdd = -64;
		if( retrigCount >= ( tremorOnTicks + tremorOffTicks ) )
			tremoloAdd = retrigCount = 0;
	}
	var retrigVolSlide = function() {
		if( retrigCount >= retrigTicks ) {
			if( replay.stmikGusSamples ) { stmikResetPositionCache = true; stmikCommandPosition = 0; }
			retrigCount = sampleIdx = 0;
			switch( retrigVolume ) {
				case 0x1: volume = volume -  1; break;
				case 0x2: volume = volume -  2; break;
				case 0x3: volume = volume -  4; break;
				case 0x4: volume = volume -  8; break;
				case 0x5: volume = volume - 16; break;
				case 0x6: volume = ( volume * 2 / 3 ) | 0; break;
				case 0x7: volume = volume >> 1; break;
				case 0x8: /* ? */ break;
				case 0x9: volume = volume +  1; break;
				case 0xA: volume = volume +  2; break;
				case 0xB: volume = volume +  4; break;
				case 0xC: volume = volume +  8; break;
				case 0xD: volume = volume + 16; break;
				case 0xE: volume = ( volume * 3 / 2 ) | 0; break;
				case 0xF: volume = volume << 1; break;
			}
			if( volume <  0 ) volume = 0;
			if( volume > volumeLimit ) volume = volumeLimit;
			stmikRefreshVolume();
		}
	}
	var calculateFrequency = function() {
		if( replay.stmikCompatibility ) {
			// Retain a current-minus-base diagnostic for the legacy observer;
			// native arpeggio and held offsets also contribute to this delta.
			vibratoAdd = stmikCurrentPeriod - period;
			freq = stmikSpeed == 0 ? 0 : stmikSourceFrequency;
			return;
		}
		if( replay.module.amigaLimits && period > 0 ) {
			if( period < 452 ) period = 452;
			if( period > 3424 ) period = 3424;
		}
		var per = period + vibratoAdd;
		if( replay.module.amigaLimits && period > 0 ) {
			if( per < 452 ) per = 452;
			if( per > 3424 ) per = 3424;
		}
		if( replay.module.linearPeriods ) {
			per = per - ( arpeggioAdd << 6 );
			if( per < 28 || per > 7680 ) per = 7680;
			freq = Math.round( replay.module.c2Rate * Math.pow( 2, ( 4608 - per ) / 768 ) );
		} else {
			per = per / Math.pow( 2, arpeggioAdd / 12 );
			if( per < 28 ) per = 29021;
			freq = Math.round( replay.module.c2Rate * 1712 / per );
		}
	}
	var calculateAmplitude = function() {
		var envVol = keyOn ? 64 : 0;
		if( instrument.volumeEnvelope.enabled )
			envVol = instrument.volumeEnvelope.calculateAmpl( volEnvTick );
		if( replay.stmikCompatibility && !stmikSampleAvailable ) envVol = 0;
		var vol = volume + tremoloAdd;
		if( vol > volumeLimit ) vol = volumeLimit;
		if( vol < 0 ) vol = 0;
		vol = vol * fadeOutVol / 0x8000;
		ampl = vol * envVol * replay.globalVol * replay.module.gain / 0x2000000;
		var envPan = 32;
		if( instrument.panningEnvelope.enabled )
			envPan = instrument.panningEnvelope.calculateAmpl( panEnvTick );
		var panRange = ( panning < 128 ) ? panning : ( 255 - panning );
		pann = ( panning + ( panRange * ( envPan - 32 ) >> 5 ) ) / 255;
	}
	var trigger = function() {
		if( noteIns > 0 && noteIns <= replay.module.numInstruments ) {
			instrument = replay.module.instruments[ noteIns ];
			var sam = instrument.samples[ instrument.keyToSample[ noteKey < 97 ? noteKey : 0 ] ];
			if( replay.stmikCompatibility ) {
				stmikInstrumentSelected = true;
				stmikSampleAvailable = sam.loopStart + sam.loopLength > 0;
				stmikC2Rate = sam.stmikC2Rate;
				stmikSampleLoop = sam.stmikSampleLoop;
			}
			volume = sam.volume >= volumeLimit ? volumeLimit : sam.volume & 0x3F;
			if( replay.stmikGusSamples ) {
				var nativeSample = replay.stmikGusSamples[ noteIns ];
				if( !nativeSample ) throw new RangeError( "Selected instrument has no prepared STMIK PCM metadata!" );
				stmikSampleOffset = 0;
				stmikSampleEnd = nativeSample.sampleEnd;
				stmikSampleLoop = nativeSample.sampleLoop;
				stmikSampleBase = nativeSample.sampleBase;
				stmikRefreshVolume();
			}
			if( sam.panning >= 0 ) panning = sam.panning & 0xFF;
			if( period > 0 && sam.loopLength > 1 ) sample = sam; /* Amiga trigger.*/
			sampleOffset = volEnvTick = panEnvTick = 0;
			fadeOutVol = 32768;
			keyOn = true;
		}
		if( noteEffect == 0x09 || noteEffect == 0x8F ) { /* Set Sample Offset. */
			if( replay.stmikGusSamples && stmikInstrumentSelected ) stmikSampleOffset = noteParam << 8;
			if( noteParam > 0 ) offsetParam = noteParam;
			sampleOffset = offsetParam << 8;
		}
		if( noteVol >= 0x10 && noteVol < 0x60 &&
			( !replay.stmikCompatibility || stmikInstrumentSelected ) )
		{
			volume = noteVol < 0x50 ? noteVol - 0x10 : volumeLimit;
			stmikRefreshVolume();
		}
		switch( noteVol & 0xF0 ) {
			case 0x80: /* Fine Vol Down.*/
				volume -= noteVol & 0xF;
				if( volume < 0 ) volume = 0;
				break;
			case 0x90: /* Fine Vol Up.*/
				volume += noteVol & 0xF;
				if( volume > volumeLimit ) volume = volumeLimit;
				break;
			case 0xA0: /* Set Vibrato Speed.*/
				if( ( noteVol & 0xF ) > 0 ) vibratoSpeed = noteVol & 0xF;
				break;
			case 0xB0: /* Vibrato.*/
				if( ( noteVol & 0xF ) > 0 ) vibratoDepth = noteVol & 0xF;
				vibrato( false );
				break;
			case 0xC0: /* Set Panning.*/
				panning = ( noteVol & 0xF ) * 17;
				break;
			case 0xF0: /* Tone Porta.*/
				if( ( noteVol & 0xF ) > 0 ) tonePortaParam = noteVol & 0xF;
				break;
		}
		if( noteKey > 0 ) {
			if( noteKey > 96 ) {
				keyOn = false;
				if( replay.stmikCompatibility && stmikInstrumentSelected ) {
					/* Released STMIK 48F2 clears the current volume and sample
					   end. Its explicit volume field is applied after the cut.
					   A later note alone cannot restore the missing sample. */
					volume = noteVol >= 0x10 && noteVol < 0x60
						? Math.min( noteVol - 0x10, volumeLimit ) : 0;
					stmikSampleAvailable = false;
					stmikSampleLoop = 0xFFFF;
					if( replay.stmikGusSamples ) {
						stmikSampleEnd = 0;
						stmikSampleLoop = 0xFFFF;
						stmikCommandPosition = 1;
						stmikRefreshVolume();
					}
					period = portaPeriod = 0xFFFF;
				}
			} else {
				var isPorta = ( noteVol & 0xF0 ) == 0xF0 ||
					noteEffect == 0x03 || noteEffect == 0x05 ||
					noteEffect == 0x87 || noteEffect == 0x8C;
				// 4914 only suppresses a note restart for raw G with a base.
				// L plus a note starts that note, then slides on later ticks.
				if( replay.stmikCompatibility ) isPorta = noteEffect == 0x87 && period != 0;
				if( !isPorta ) sample = instrument.samples[ instrument.keyToSample[ noteKey ] ];
				var fineTune = sample.fineTune;
				if( noteEffect == 0x75 || noteEffect == 0xF2 ) { /* Set Fine Tune. */
					fineTune = ( ( noteParam & 0xF ) << 4 ) - 128;
				}
				var key = noteKey + sample.relNote;
				if( key < 1 ) key = 1;
				if( key > 120 ) key = 120;
				var per = ( key << 6 ) + ( fineTune >> 1 );
				if( replay.stmikCompatibility ) {
					var nativeKey = noteKey - 1;
					var rawPeriod = IBXM_STMIK_NOTE_PERIODS[ nativeKey % 12 ] >> ( nativeKey / 12 | 0 );
					var nativeRate = instrument.samples[ 0 ].stmikC2Rate;
					// The source uses the selected instrument's exact low word,
					// even when G retains an older sounding sample.
					portaPeriod = nativeRate > 0 ? Math.min( 32767,
						Math.floor( rawPeriod * 8363 / nativeRate ) ) : 32767;
				} else if( replay.module.linearPeriods ) {
					portaPeriod = 7744 - per;
				} else {
					portaPeriod = 29021 * Math.pow( 2, -per / 768 );
				}
				if( !isPorta ) {
					if( replay.stmikGusSamples && stmikInstrumentSelected ) {
						stmikResetPositionCache = true;
						stmikCommandPosition = stmikSampleOffset;
					}
					period = portaPeriod;
					if( replay.stmikCompatibility ) stmikSetCurrentPeriod( period );
					sampleIdx = sampleOffset;
					if( vibratoType < 4 ) vibratoPhase = 0;
					if( tremoloType < 4 ) tremoloPhase = 0;
					retrigCount = autoVibratoCount = 0;
				}
				if( replay.stmikCompatibility ) { period = portaPeriod; stmikLastKey = noteKey; }
			}
		}
	}
}

function IBXMNote() {
	this.key = 0;
	this.instrument = 0;
	this.volume = 0;
	this.effect = 0;
	this.param = 0;
	this.toChars = function( chars ) {
		const keyToString = "A-A#B-C-C#D-D#E-F-F#G-G#";
		const b36ToString = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
		chars[ 0 ] = ( this.key > 0 && this.key < 118 ) ? keyToString.codePointAt( ( ( this.key + 2 ) % 12 ) * 2 ) : 45;
		chars[ 1 ] = ( this.key > 0 && this.key < 118 ) ? keyToString.codePointAt( ( ( this.key + 2 ) % 12 ) * 2 + 1 ) : 45;
		chars[ 2 ] = ( this.key > 0 && this.key < 118 ) ? 48 + ( ( ( this.key + 2 ) / 12 ) | 0 ) : 45;
		chars[ 3 ] = ( this.instrument > 0xF && this.instrument < 0xFF ) ? b36ToString.codePointAt( ( this.instrument >> 4 ) & 0xF ) : 45;
		chars[ 4 ] = ( this.instrument > 0x0 && this.instrument < 0xFF ) ? b36ToString.codePointAt( this.instrument & 0xF ) : 45;
		chars[ 5 ] = ( this.volume > 0xF && this.volume < 0xFF ) ? b36ToString.codePointAt( ( this.volume >> 4 ) & 0xF ) : 45;
		chars[ 6 ] = ( this.volume > 0x0 && this.volume < 0xFF ) ? b36ToString.codePointAt( this.volume & 0xF ) : 45;
		if( ( this.effect > 0 || this.param > 0 ) && this.effect < 36 ) {
			chars[ 7 ] = b36ToString.codePointAt( this.effect );
		} else if( this.effect > 0x80 && this.effect < 0x9F ) {
			chars[ 7 ] = 96 + ( this.effect & 0x1F );
		} else {
			chars[ 7 ] = 45;
		}
		chars[ 8 ] = ( this.effect > 0 || this.param > 0 ) ? b36ToString.codePointAt( ( this.param >> 4 ) & 0xF ) : 45;
		chars[ 9 ] = ( this.effect > 0 || this.param > 0 ) ? b36ToString.codePointAt( this.param & 0xF ) : 45;
		return chars;
	}
}

function IBXMPattern( numChannels, numRows ) {
	this.numRows = numRows;
	this.data = new Int8Array( numChannels * numRows * 5 );
	this.getNote = function( index, note ) {
		var offset = index * 5;
		note.key = this.data[ offset ] & 0xFF;
		note.instrument = this.data[ offset + 1 ] & 0xFF;
		note.volume = this.data[ offset + 2 ] & 0xFF;
		note.effect = this.data[ offset + 3 ] & 0xFF;
		note.param = this.data[ offset + 4 ] & 0xFF;
		note.s3mEffectParam = this.s3mEffectParams ? this.s3mEffectParams[ index ] : null;
		note.s3mTokenPresent = this.s3mTokenPresent ? this.s3mTokenPresent[ index ] != 0 : null;
		return note;
	}
}

function IBXMInstrument() {
	this.name = "";
	this.numSamples = 1;
	this.vibratoType = 0;
	this.vibratoSweep = 0;
	this.vibratoDepth = 0;
	this.vibratoRate = 0;
	this.volumeFadeOut = 0;
	this.volumeEnvelope = new IBXMEnvelope();
	this.panningEnvelope = new IBXMEnvelope();
	this.keyToSample = new Int8Array( 97 );
	this.samples = [ new IBXMSample() ];
}

function IBXMEnvelope() {
	this.enabled = false;
	this.sustain = false;
	this.looped = false;
	this.sustainTick = 0;
	this.loopStartTick = 0;
	this.loopEndTick = 0;
	this.numPoints = 1;
	this.pointsTick = new Int32Array( 1 );
	this.pointsAmpl = new Int32Array( 1 );
	this.nextTick = function( tick, keyOn ) {
		tick++;
		if( this.looped && tick >= this.loopEndTick ) tick = this.loopStartTick;
		if( this.sustain && keyOn && tick >= this.sustainTick ) tick = this.sustainTick;
		return tick;
	}
	this.calculateAmpl = function( tick ) {
		var ampl = this.pointsAmpl[ this.numPoints - 1 ];
		if( tick < this.pointsTick[ this.numPoints - 1 ] ) {
			var point = 0;
			for( var idx = 1; idx < this.numPoints; idx++ )
				if( this.pointsTick[ idx ] <= tick ) point = idx;
			ampl = this.pointsAmpl[ point ];
			var dt = this.pointsTick[ point + 1 ] - this.pointsTick[ point ];
			if( dt > 0 ) {
				var da = this.pointsAmpl[ point + 1 ] - this.pointsAmpl[ point ];
				ampl += ( da / dt ) * ( tick - this.pointsTick[ point ] );
			}
		}
		return ampl;
	}
}

function IBXMSample() {
	this.name = "";
	this.volume = 0;
	this.panning = -1;
	this.relNote = 0;
	this.fineTune = 0;
	this.stmikSampleLoop = 0;
	this.loopStart = 0;
	this.loopLength = 0;
	this.sampleData = new Int16Array( 1 );
	this.setSampleData = function( sampleData, loopStart, loopLength, pingPong ) {
		var sampleLength = sampleData.length;
		/* Fix loop if necessary.*/
		if( loopStart < 0 || loopStart > sampleLength )
			loopStart = sampleLength;
		if( loopLength < 0 || ( loopStart + loopLength ) > sampleLength )
			loopLength = sampleLength - loopStart;
		sampleLength = loopStart + loopLength;
		/* Allocate new sample.*/
		var newSampleData = new Int16Array( sampleLength + ( pingPong ? loopLength : 0 ) + 1 );
		newSampleData.set( sampleData.subarray( 0, sampleLength ) );
		sampleData = newSampleData;
		if( pingPong ) {
			/* Calculate reversed loop.*/
			for( var idx = 0; idx < loopLength; idx++ )
				sampleData[ sampleLength + idx ] = sampleData[ sampleLength - idx - 1 ];
			loopLength *= 2;
		}
		/* Extend loop for linear interpolation.*/
		sampleData[ loopStart + loopLength ] = sampleData[ loopStart ];
		this.sampleData = sampleData;
		this.loopStart = loopStart;
		this.loopLength = loopLength;
	}
}

function IBXMData( buffer ) {
	this.sByte = function( offset ) {
		return buffer[ offset ] | 0;
	}
	this.uByte = function( offset ) {
		return buffer[ offset ] & 0xFF;
	}
	this.ubeShort = function( offset ) {
		return ( ( buffer[ offset ] & 0xFF ) << 8 ) | ( buffer[ offset + 1 ] & 0xFF );
	}
	this.uleShort = function( offset ) {
		return ( buffer[ offset ] & 0xFF ) | ( ( buffer[ offset + 1 ] & 0xFF ) << 8 );
	}
	this.uleInt = function( offset ) {
		var value = buffer[ offset ] & 0xFF;
		value = value | ( ( buffer[ offset + 1 ] & 0xFF ) << 8 );
		value = value | ( ( buffer[ offset + 2 ] & 0xFF ) << 16 );
		value = value | ( ( buffer[ offset + 3 ] & 0x7F ) << 24 );
		return value;
	}
	this.strLatin1 = function( offset, length ) {
		var str = new Array( length );
		for( var idx = 0; idx < length; idx++ ) {
			var chr = buffer[ offset + idx ] & 0xFF;
			str[ idx ] = String.fromCharCode( chr < 32 ? 32 : chr );
		}
		return str.join('');
	}
	this.samS8 = function( offset, length ) {
		var sampleData = new Int16Array( length );
		for( var idx = 0; idx < length; idx++ ) {
			sampleData[ idx ] = buffer[ offset + idx ] << 8;
		}
		return sampleData;
	}
	this.samS8D = function( offset, length ) {
		var sampleData = new Int16Array( length );
		var sam = 0;
		for( var idx = 0; idx < length; idx++ ) {
			sam += buffer[ offset + idx ] | 0;
			sampleData[ idx ] = sam << 8;
		}
		return sampleData;
	}
	this.samU8 = function( offset, length ) {
		var sampleData = new Int16Array( length );
		for( var idx = 0; idx < length; idx++ ) {
			sampleData[ idx ] = ( ( buffer[ offset + idx ] & 0xFF ) - 128 ) << 8;
		}
		return sampleData;
	}
	this.samS16 = function( offset, samples ) {
		var sampleData = new Int16Array( samples );
		for( var idx = 0; idx < samples; idx++ ) {
			sampleData[ idx ] = ( buffer[ offset + idx * 2 ] & 0xFF ) | ( buffer[ offset + idx * 2 + 1 ] << 8 );
		}
		return sampleData;
	}
	this.samS16D = function( offset, samples ) {
		var sampleData = new Int16Array( samples );
		var sam = 0;
		for( var idx = 0; idx < samples; idx++ ) {
			sam += ( buffer[ offset + idx * 2 ] & 0xFF ) | ( buffer[ offset + idx * 2 + 1 ] << 8 );
			sampleData[ idx ] = sam;
		}
		return sampleData;
	}
	this.samU16 = function( offset, samples ) {
		var sampleData = new Int16Array( samples );
		for( var idx = 0; idx < samples; idx++ ) {
			var sam = ( buffer[ offset + idx * 2 ] & 0xFF ) | ( ( buffer[ offset + idx * 2 + 1 ] & 0xFF ) << 8 );
			sampleData[ idx ] = sam - 32768;
		}
		return sampleData;
	}
}

function IBXMModule( moduleData ) {
	this.songName = "Blank";
	this.numChannels = 4;
	this.numInstruments = 1;
	this.numPatterns = 1;
	this.sequenceLength = 1;
	this.restartPos = 0;
	this.defaultGVol = 64;
	this.defaultSpeed = 6;
	this.defaultTempo = 125;
	this.c2Rate = 8287;
	this.gain = 64;
	this.linearPeriods = false;
	this.fastVolSlides = false;
	this.isS3M = false;
	this.amigaLimits = false;
	this.defaultPanning = new Int32Array( [ 51, 204, 204, 51 ] );
	this.sequence = new Int32Array( 1 );
	this.patterns = [ new IBXMPattern( 4, 64 ) ];
	this.instruments = [ new IBXMInstrument(), new IBXMInstrument() ];
	this.loadXM = function( ibxmData ) {
		if( ibxmData.uleShort( 58 ) != 0x0104 )
			throw "XM format version must be 0x0104!";
		this.songName = ibxmData.strLatin1( 17, 20 );
		var deltaEnv = ibxmData.strLatin1( 38, 20 ).startsWith( "DigiBooster Pro" );
		var dataOffset = 60 + ibxmData.uleInt( 60 );
		this.sequenceLength = ibxmData.uleShort( 64 );
		this.restartPos = ibxmData.uleShort( 66 );
		this.numChannels = ibxmData.uleShort( 68 );
		this.numPatterns = ibxmData.uleShort( 70 );
		this.numInstruments = ibxmData.uleShort( 72 );
		this.linearPeriods = ( ibxmData.uleShort( 74 ) & 0x1 ) > 0;
		this.defaultGVol = 64;
		this.defaultSpeed = ibxmData.uleShort( 76 );
		this.defaultTempo = ibxmData.uleShort( 78 );
		this.c2Rate = 8363;
		this.gain = 64;
		this.fastVolSlides = false;
		this.defaultPanning = new Int32Array( this.numChannels );
		for( var idx = 0; idx < this.numChannels; idx++ ) this.defaultPanning[ idx ] = 128;
		this.sequence = new Int32Array( this.sequenceLength );
		for( var seqIdx = 0; seqIdx < this.sequenceLength; seqIdx++ ) {
			var entry = ibxmData.uByte( 80 + seqIdx );
			this.sequence[ seqIdx ] = entry < this.numPatterns ? entry : 0;
		}
		this.patterns = new Array( this.numPatterns );
		for( var patIdx = 0; patIdx < this.numPatterns; patIdx++ ) {
			if( ibxmData.uByte( dataOffset + 4 ) != 0 )
				throw "Unknown pattern packing type!";
			var numRows = ibxmData.uleShort( dataOffset + 5 );
			if( numRows < 1 ) {
				numRows = 1;
			}
			var numNotes = numRows * this.numChannels;
			var pattern = this.patterns[ patIdx ] = new IBXMPattern( this.numChannels, numRows );
			var patternDataLength = ibxmData.uleShort( dataOffset + 7 );
			dataOffset += ibxmData.uleInt( dataOffset );
			var nextOffset = dataOffset + patternDataLength;
			if( patternDataLength > 0 ) {
				var patternDataOffset = 0;
				for( var note = 0; note < numNotes; note++ ) {
					var flags = ibxmData.uByte( dataOffset );
					if( ( flags & 0x80 ) == 0 ) flags = 0x1F; else dataOffset++;
					var key = ( flags & 0x01 ) > 0 ? ibxmData.sByte( dataOffset++ ) : 0;
					pattern.data[ patternDataOffset++ ] = key;
					var ins = ( flags & 0x02 ) > 0 ? ibxmData.sByte( dataOffset++ ) : 0;
					pattern.data[ patternDataOffset++ ] = ins;
					var vol = ( flags & 0x04 ) > 0 ? ibxmData.sByte( dataOffset++ ) : 0;
					pattern.data[ patternDataOffset++ ] = vol;
					var fxc = ( flags & 0x08 ) > 0 ? ibxmData.sByte( dataOffset++ ) : 0;
					var fxp = ( flags & 0x10 ) > 0 ? ibxmData.sByte( dataOffset++ ) : 0;
					if( fxc >= 0x40 ) fxc = fxp = 0;
					pattern.data[ patternDataOffset++ ] = fxc;
					pattern.data[ patternDataOffset++ ] = fxp;
				}
			}
			dataOffset = nextOffset;
		}
		this.instruments = new Array( this.numInstruments + 1 );
		this.instruments[ 0 ] = new IBXMInstrument();
		for( var insIdx = 1; insIdx <= this.numInstruments; insIdx++ ) {
			var instrument = this.instruments[ insIdx ] = new IBXMInstrument();
			instrument.name = ibxmData.strLatin1( dataOffset + 4, 22 );
			var numSamples = ibxmData.uleShort( dataOffset + 27 );
			if( numSamples > 0 ) {
				instrument.numSamples = numSamples;
				instrument.samples = new Array( numSamples );
				for( var keyIdx = 0; keyIdx < 96; keyIdx++ ) {
					var sampleIdx = ibxmData.uByte( dataOffset + 33 + keyIdx );
					instrument.keyToSample[ keyIdx + 1 ] = sampleIdx < numSamples ? sampleIdx : 0;
				}
				var volEnv = instrument.volumeEnvelope = new IBXMEnvelope();
				volEnv.pointsTick = new Int32Array( 16 );
				volEnv.pointsAmpl = new Int32Array( 16 );
				var pointTick = 0;
				for( var point = 0; point < 12; point++ ) {
					var pointOffset = dataOffset + 129 + ( point * 4 );
					pointTick = ( deltaEnv ? pointTick : 0 ) + ibxmData.uleShort( pointOffset );
					volEnv.pointsTick[ point ] = pointTick;
					volEnv.pointsAmpl[ point ] = ibxmData.uleShort( pointOffset + 2 );
				}
				var panEnv = instrument.panningEnvelope = new IBXMEnvelope();
				panEnv.pointsTick = new Int32Array( 16 );
				panEnv.pointsAmpl = new Int32Array( 16 );
				pointTick = 0;
				for( var point = 0; point < 12; point++ ) {
					var pointOffset = dataOffset + 177 + ( point * 4 );
					pointTick = ( deltaEnv ? pointTick : 0 ) + ibxmData.uleShort( pointOffset );
					panEnv.pointsTick[ point ] = pointTick;
					panEnv.pointsAmpl[ point ] = ibxmData.uleShort( pointOffset + 2 );
				}
				volEnv.numPoints = ibxmData.uByte( dataOffset + 225 );
				if( volEnv.numPoints > 12 ) volEnv.numPoints = 0;
				panEnv.numPoints = ibxmData.uByte( dataOffset + 226 );
				if( panEnv.numPoints > 12 ) panEnv.numPoints = 0;
				volEnv.sustainTick = volEnv.pointsTick[ ibxmData.uByte( dataOffset + 227 ) & 0xF ];
				volEnv.loopStartTick = volEnv.pointsTick[ ibxmData.uByte( dataOffset + 228 ) & 0xF ];
				volEnv.loopEndTick = volEnv.pointsTick[ ibxmData.uByte( dataOffset + 229 ) & 0xF ];
				panEnv.sustainTick = panEnv.pointsTick[ ibxmData.uByte( dataOffset + 230 ) & 0xF ];
				panEnv.loopStartTick = panEnv.pointsTick[ ibxmData.uByte( dataOffset + 231 ) & 0xF ];
				panEnv.loopEndTick = panEnv.pointsTick[ ibxmData.uByte( dataOffset + 232 ) & 0xF ];
				volEnv.enabled = volEnv.numPoints > 0 && ( ibxmData.uByte( dataOffset + 233 ) & 0x1 ) > 0;
				volEnv.sustain = ( ibxmData.uByte( dataOffset + 233 ) & 0x2 ) > 0;
				volEnv.looped = ( ibxmData.uByte( dataOffset + 233 ) & 0x4 ) > 0;
				panEnv.enabled = panEnv.numPoints > 0 && ( ibxmData.uByte( dataOffset + 234 ) & 0x1 ) > 0;
				panEnv.sustain = ( ibxmData.uByte( dataOffset + 234 ) & 0x2 ) > 0;
				panEnv.looped = ( ibxmData.uByte( dataOffset + 234 ) & 0x4 ) > 0;
				instrument.vibratoType = ibxmData.uByte( dataOffset + 235 );
				instrument.vibratoSweep = ibxmData.uByte( dataOffset + 236 );
				instrument.vibratoDepth = ibxmData.uByte( dataOffset + 237 );
				instrument.vibratoRate = ibxmData.uByte( dataOffset + 238 );
				instrument.volumeFadeOut = ibxmData.uleShort( dataOffset + 239 );
			}
			dataOffset += ibxmData.uleInt( dataOffset );
			var sampleHeaderOffset = dataOffset;
			dataOffset += numSamples * 40;
			for( var samIdx = 0; samIdx < numSamples; samIdx++ ) {
				var sample = instrument.samples[ samIdx ] = new IBXMSample();
				var sampleDataBytes = ibxmData.uleInt( sampleHeaderOffset );
				var sampleLoopStart = ibxmData.uleInt( sampleHeaderOffset + 4 );
				var sampleLoopLength = ibxmData.uleInt( sampleHeaderOffset + 8 );
				sample.volume = ibxmData.sByte( sampleHeaderOffset + 12 );
				sample.fineTune = ibxmData.sByte( sampleHeaderOffset + 13 );
				var looped = ( ibxmData.uByte( sampleHeaderOffset + 14 ) & 0x3 ) > 0;
				var pingPong = ( ibxmData.uByte( sampleHeaderOffset + 14 ) & 0x2 ) > 0;
				var sixteenBit = ( ibxmData.uByte( sampleHeaderOffset + 14 ) & 0x10 ) > 0;
				sample.panning = ibxmData.uByte( sampleHeaderOffset + 15 );
				sample.relNote = ibxmData.sByte( sampleHeaderOffset + 16 );
				sample.name = ibxmData.strLatin1( sampleHeaderOffset + 18, 22 );
				sampleHeaderOffset += 40;
				if( !looped || ( sampleLoopStart + sampleLoopLength ) > sampleDataBytes ) {
					sampleLoopStart = sampleDataBytes;
					sampleLoopLength = 0;
				}
				if( sixteenBit ) {
					sample.setSampleData( ibxmData.samS16D( dataOffset, sampleDataBytes >> 1 ), sampleLoopStart >> 1, sampleLoopLength >> 1, pingPong );
				} else {
					sample.setSampleData( ibxmData.samS8D( dataOffset, sampleDataBytes ), sampleLoopStart, sampleLoopLength, pingPong );
				}
				dataOffset += sampleDataBytes;
			}
		}
	}
	this.loadS3M = function( ibxmData ) {
		this.isS3M = true;
		this.songName = ibxmData.strLatin1( 0, 28 );
		this.sequenceLength = ibxmData.uleShort( 32 );
		this.numInstruments = ibxmData.uleShort( 34 );
		this.numPatterns = ibxmData.uleShort( 36 );
		var flags = ibxmData.uleShort( 38 );
		this.amigaLimits = ( flags & 0x10 ) == 0x10;
		var version = ibxmData.uleShort( 40 );
		this.fastVolSlides = ( ( flags & 0x40 ) == 0x40 ) || version == 0x1300;
		var signedSamples = ibxmData.uleShort( 42 ) == 1;
		if( ibxmData.uleInt( 44 ) != 0x4d524353 ) throw "Not an S3M file!";
		this.defaultGVol = ibxmData.uByte( 48 );
		this.defaultSpeed = ibxmData.uByte( 49 );
		this.defaultTempo = ibxmData.uByte( 50 );
		this.c2Rate = 8363;
		this.gain = ibxmData.uByte( 51 ) & 0x7F;
		var stereoMode = ( ibxmData.uByte( 51 ) & 0x80 ) == 0x80;
		var defaultPan = ibxmData.uByte( 53 ) == 0xFC;
		var channelMap = new Int32Array( 32 );
		this.s3mPhysicalChannels = [];
		this.numChannels = 0;
		for( var chanIdx = 0; chanIdx < 32; chanIdx++ ) {
			channelMap[ chanIdx ] = -1;
			if( ibxmData.uByte( 64 + chanIdx ) < 16 ) {
				channelMap[ chanIdx ] = this.numChannels++;
				this.s3mPhysicalChannels.push( ibxmData.uByte( 64 + chanIdx ) );
			}
		}
		var moduleDataIdx = 96 + this.sequenceLength;
		this.sequence = new Int32Array( this.sequenceLength );
		for( var seqIdx = 0; seqIdx < this.sequenceLength; seqIdx++ )
			this.sequence[ seqIdx ] = ibxmData.uByte( 96 + seqIdx );
		while( this.sequenceLength > 0 && this.sequence[ this.sequenceLength - 1 ] >= this.numPatterns )
			this.sequenceLength--;
		this.instruments = new Array( this.numInstruments + 1 );
		this.instruments[ 0 ] = new IBXMInstrument();
		for( var instIdx = 1; instIdx <= this.numInstruments; instIdx++ ) {
			var instrument = this.instruments[ instIdx ] = new IBXMInstrument();
			var sample = instrument.samples[ 0 ];
			var instOffset = ibxmData.uleShort( moduleDataIdx ) << 4;
			moduleDataIdx += 2;
			instrument.name = ibxmData.strLatin1( instOffset + 48, 28 );
			if( ibxmData.uByte( instOffset ) != 1 ) continue;
			if( ibxmData.uleShort( instOffset + 76 ) != 0x4353 ) continue;
			var sampleOffset = ibxmData.uByte( instOffset + 13 ) << 20;
			sampleOffset += ibxmData.uleShort( instOffset + 14 ) << 4;
			var sampleLength = ibxmData.uleInt( instOffset + 16 );
			var loopStart = ibxmData.uleInt( instOffset + 20 );
			var loopLength = ibxmData.uleInt( instOffset + 24 ) - loopStart;
			sample.volume = ibxmData.uByte( instOffset + 28 );
			sample.panning = -1;
			var packed = ibxmData.uByte( instOffset + 30 ) != 0;
			var loopOn = ( ibxmData.uByte( instOffset + 31 ) & 0x1 ) == 0x1;
			// STARTEMS checkins clamps length/start before STMIK 48AB reads
			// the loop word. Keep it apart from IBXM's adjusted PCM loop.
			sample.stmikSampleLoop = sampleLength > 0 && loopOn && loopLength > 0
				? Math.min( loopStart, sampleLength, 64000 ) & 0xFFFF : 0xFFFF;
			if( loopStart + loopLength > sampleLength )
				loopLength = sampleLength - loopStart;
			if( loopLength < 1 || !loopOn ) {
				loopStart = sampleLength;
				loopLength = 0;
			}
			var stereo = ( ibxmData.uByte( instOffset + 31 ) & 0x2 ) == 0x2;
			var sixteenBit = ( ibxmData.uByte( instOffset + 31 ) & 0x4 ) == 0x4;
			if( packed ) throw "Packed samples not supported!";
			var c2Rate = ibxmData.uleInt( instOffset + 32 );
			sample.stmikC2Rate = c2Rate & 0xFFFF;
			var tune = ( Math.log( c2Rate ) - Math.log( this.c2Rate ) ) * 12 / Math.log( 2 );
			sample.relNote = Math.round( tune );
			sample.fineTune = Math.round( ( tune - sample.relNote ) * 128 );
			if( sixteenBit ) {
				if( signedSamples ) {
					sample.setSampleData( ibxmData.samS16( sampleOffset, sampleLength ), loopStart, loopLength, false );
				} else {
					sample.setSampleData( ibxmData.samU16( sampleOffset, sampleLength ), loopStart, loopLength, false );
				}
			} else {
				if( signedSamples ) {
					sample.setSampleData( ibxmData.samS8( sampleOffset, sampleLength ), loopStart, loopLength, false );
				} else {
					sample.setSampleData( ibxmData.samU8( sampleOffset, sampleLength ), loopStart, loopLength, false );
				}
			}
		}
		this.patterns = new Array( this.numPatterns );
		for( var patIdx = 0; patIdx < this.numPatterns; patIdx++ ) {
			var pattern = this.patterns[ patIdx ] = new IBXMPattern( this.numChannels, 64 );
			pattern.s3mEffectParams = new Uint8Array( this.numChannels * 64 );
			pattern.s3mTokenPresent = new Uint8Array( this.numChannels * 64 );
			pattern.s3mPhysicalTokenOrder = Array.from( { length: 64 }, function() { return []; } );
			var inOffset = ( ibxmData.uleShort( moduleDataIdx ) << 4 ) + 2;
			var rowIdx = 0;
			while( rowIdx < 64 ) {
				var token = ibxmData.uByte( inOffset++ );
				if( token == 0 ) {
					rowIdx++;
					continue;
				}
				var noteKey = 0;
				var noteIns = 0;
				if( ( token & 0x20 ) == 0x20 ) { /* Key + Instrument.*/
					noteKey = ibxmData.uByte( inOffset++ );
					noteIns = ibxmData.uByte( inOffset++ );
					if( noteKey < 0xFE )
						noteKey = ( noteKey >> 4 ) * 12 + ( noteKey & 0xF ) + 1;
					if( noteKey == 0xFF ) noteKey = 0;
				}
				var noteVol = 0;
				if( ( token & 0x40 ) == 0x40 ) { /* Volume Column.*/
					noteVol = ( ibxmData.uByte( inOffset++ ) & 0x7F ) + 0x10;
					if( noteVol > 0x50 ) noteVol = 0;
				}
				var noteEffect = 0;
				var noteParam = 0;
				var rawEffectParam = 0;
				if( ( token & 0x80 ) == 0x80 ) { /* Effect + Param.*/
					noteEffect = ibxmData.uByte( inOffset++ );
					rawEffectParam = noteParam = ibxmData.uByte( inOffset++ );
					if( noteEffect < 1 || noteEffect >= 0x40 )
						noteEffect = noteParam = 0;
					if( noteEffect > 0 ) noteEffect += 0x80;
				}
				var chanIdx = channelMap[ token & 0x1F ];
				if( chanIdx >= 0 ) {
					pattern.s3mPhysicalTokenOrder[ rowIdx ].push( this.s3mPhysicalChannels[ chanIdx ] );
					var noteOffset = ( rowIdx * this.numChannels + chanIdx ) * 5;
					pattern.data[ noteOffset     ] = noteKey;
					pattern.data[ noteOffset + 1 ] = noteIns;
					pattern.data[ noteOffset + 2 ] = noteVol;
					pattern.data[ noteOffset + 3 ] = noteEffect;
					pattern.data[ noteOffset + 4 ] = noteParam;
					pattern.s3mEffectParams[ rowIdx * this.numChannels + chanIdx ] = rawEffectParam;
					pattern.s3mTokenPresent[ rowIdx * this.numChannels + chanIdx ] = 1;
				}
			}
			moduleDataIdx += 2;
		}
		this.defaultPanning = new Int32Array( this.numChannels );
		for( var chanIdx = 0; chanIdx < 32; chanIdx++ ) {
			if( channelMap[ chanIdx ] < 0 ) continue;
			var panning = 7;
			if( stereoMode ) {
				panning = 12;
				if( ibxmData.uByte( 64 + chanIdx ) < 8 ) panning = 3;
			}
			if( defaultPan ) {
				var panFlags = ibxmData.uByte( moduleDataIdx + chanIdx );
				if( ( panFlags & 0x20 ) == 0x20 ) panning = panFlags & 0xF;
			}
			this.defaultPanning[ channelMap[ chanIdx ] ] = panning * 17;
		}
	}
	this.loadMod = function( ibxmData ) {
		this.songName = ibxmData.strLatin1( 0, 20 );
		this.sequenceLength = ibxmData.uByte( 950 ) & 0x7F;
		this.restartPos = ibxmData.uByte( 951 ) & 0x7F;
		if( this.restartPos >= this.sequenceLength ) this.restartPos = 0;
		this.sequence = new Int32Array( 128 );
		for( var seqIdx = 0; seqIdx < 128; seqIdx++ ) {
			var patIdx = ibxmData.uByte( 952 + seqIdx ) & 0x7F;
			this.sequence[ seqIdx ] = patIdx;
			if( patIdx >= this.numPatterns ) this.numPatterns = patIdx + 1;
		}
		switch( ibxmData.ubeShort( 1082 ) ) {
			case 0x4b2e: /* M.K. */
			case 0x4b21: /* M!K! */
			case 0x5434: /* FLT4 */
				this.numChannels = 4;
				this.c2Rate = 8287; /* PAL */
				this.gain = 64;
				break;
			case 0x484e: /* xCHN */
				this.numChannels = ibxmData.uByte( 1080 ) - 48;
				this.c2Rate = 8363; /* NTSC */
				this.gain = 32;
				break;
			case 0x4348: /* xxCH */
				this.numChannels  = ( ibxmData.uByte( 1080 ) - 48 ) * 10;
				this.numChannels += ibxmData.uByte( 1081 ) - 48;
				this.c2Rate = 8363; /* NTSC */
				this.gain = 32;
				break;
			default:
				throw "MOD Format not recognised!";
		}
		this.defaultGVol = 64;
		this.defaultSpeed = 6;
		this.defaultTempo = 125;
		this.linearPeriods = false;
		this.fastVolSlides = false;
		this.defaultPanning = new Int32Array( this.numChannels );
		for( var idx = 0; idx < this.numChannels; idx++ ) {
			this.defaultPanning[ idx ] = 51;
			if( ( idx & 3 ) == 1 || ( idx & 3 ) == 2 )
				this.defaultPanning[ idx ] = 204;
		}
		var moduleDataIdx = 1084;
		this.patterns = new Array( this.numPatterns );
		for( var patIdx = 0; patIdx < this.numPatterns; patIdx++ ) {
			var pattern = this.patterns[ patIdx ] = new IBXMPattern( this.numChannels, 64 );
			for( var patDataIdx = 0; patDataIdx < pattern.data.length; patDataIdx += 5 ) {
				var period = ( ibxmData.uByte( moduleDataIdx ) & 0xF ) << 8;
				period = ( period | ibxmData.uByte( moduleDataIdx + 1 ) ) * 4;
				if( period >= 112 && period <= 6848 ) {
					var key = Math.round( -12 * Math.log( period / 29021 ) / Math.log( 2 ) );
					pattern.data[ patDataIdx ] = key;
				}
				var ins = ( ibxmData.uByte( moduleDataIdx + 2 ) & 0xF0 ) >> 4;
				ins = ins | ibxmData.uByte( moduleDataIdx ) & 0x10;
				pattern.data[ patDataIdx + 1 ] = ins;
				var effect = ibxmData.uByte( moduleDataIdx + 2 ) & 0x0F;
				var param  = ibxmData.uByte( moduleDataIdx + 3 );
				if( param == 0 && ( effect < 3 || effect == 0xA ) ) effect = 0;
				if( param == 0 && ( effect == 5 || effect == 6 ) ) effect -= 2;
				if( effect == 8 ) {
					if( this.numChannels == 4 ) {
						effect = param = 0;
					} else if( param > 128 ) {
						param = 128;
					} else {
						param = ( param * 255 ) >> 7;
					}
				}
				pattern.data[ patDataIdx + 3 ] = effect;
				pattern.data[ patDataIdx + 4 ] = param;
				moduleDataIdx += 4;
			}
		}
		this.numInstruments = 31;
		this.instruments = new Array( this.numInstruments + 1 );
		this.instruments[ 0 ] = new IBXMInstrument();
		for( var instIdx = 1; instIdx <= this.numInstruments; instIdx++ ) {
			var instrument = this.instruments[ instIdx ] = new IBXMInstrument();
			var sample = instrument.samples[ 0 ];
			instrument.name = ibxmData.strLatin1( instIdx * 30 - 10, 22 );
			var sampleLength = ibxmData.ubeShort( instIdx * 30 + 12 ) * 2;
			var fineTune = ( ibxmData.uByte( instIdx * 30 + 14 ) & 0xF ) << 4;
			sample.fineTune = ( fineTune < 128 ) ? fineTune : fineTune - 256;
			var volume = ibxmData.uByte( instIdx * 30 + 15 ) & 0x7F;
			sample.volume = ( volume <= 64 ) ? volume : 64;
			sample.panning = -1;
			var loopStart = ibxmData.ubeShort( instIdx * 30 + 16 ) * 2;
			var loopLength = ibxmData.ubeShort( instIdx * 30 + 18 ) * 2;
			if( loopStart + loopLength > sampleLength ) {
				if( loopStart / 2 + loopLength <= sampleLength ) {
					/* Some old modules have loop start in bytes. */
					loopStart = loopStart / 2;
				} else {
					loopLength = sampleLength - loopStart;
				}
			}
			if( loopLength < 4 ) {
				loopStart = sampleLength;
				loopLength = 0;
			}
			sample.setSampleData( ibxmData.samS8( moduleDataIdx, sampleLength ), loopStart, loopLength, false );
			moduleDataIdx += sampleLength;
		}
	}
	if( moduleData ) {
		var ibxmData = new IBXMData( moduleData );
		if( ibxmData.strLatin1( 0, 17 ) == "Extended Module: " ) {
			this.loadXM( ibxmData );
		} else if( ibxmData.strLatin1( 44, 4 ) == "SCRM" ) {
			this.loadS3M( ibxmData );
		} else {
			this.loadMod( ibxmData );
		}
		if( this.numChannels < 1 || this.numPatterns < 1 || this.sequenceLength < 1 ) throw "Invalid module file!";
	}
}

export { IBXMModule, IBXMReplay, IBXM_SECOND_REALITY_S3M_EFFECTS };
