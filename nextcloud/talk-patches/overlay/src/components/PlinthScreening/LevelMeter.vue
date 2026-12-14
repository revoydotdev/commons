<!--
  - Plinth 0064: stereo level meter of the film being screened (left and right peaks, -60..0 dBFS).
-->

<template>
	<div class="plinth-level-meter" role="img" :aria-label="t('spreed', 'Sound level')">
		<div v-for="side in sides" :key="side.key" class="plinth-level-meter__row">
			<span class="plinth-level-meter__label" aria-hidden="true">{{ side.label }}</span>
			<div class="plinth-level-meter__track">
				<div
					class="plinth-level-meter__bar"
					:class="{ 'plinth-level-meter__bar--hot': side.value > 0.95 }"
					:style="{ transform: 'scaleX(' + side.value + ')' }" />
			</div>
		</div>
	</div>
</template>

<script>
import { t } from '@nextcloud/l10n'

export default {
	name: 'LevelMeter',

	props: {
		left: {
			type: Number,
			default: 0,
		},

		right: {
			type: Number,
			default: 0,
		},
	},

	computed: {
		sides() {
			return [
				{ key: 'l', label: 'L', value: this.left },
				{ key: 'r', label: 'R', value: this.right },
			]
		},
	},

	methods: {
		t,
	},
}
</script>

<style lang="scss" scoped>
.plinth-level-meter {
	display: flex;
	flex-direction: column;
	gap: 4px;
	width: 100%;

	&__row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	&__label {
		width: 1em;
		font-size: 12px;
		color: var(--color-text-maxcontrast);
	}

	&__track {
		flex: 1;
		height: 8px;
		border-radius: 999px;
		background: var(--color-background-dark);
		overflow: hidden;
	}

	&__bar {
		height: 100%;
		width: 100%;
		transform-origin: left center;
		background: var(--color-success, #2e7d32);
		transition: transform 0.1s linear;

		&--hot {
			background: var(--color-warning, #ed6c02);
		}
	}
}

[dir='rtl'] .plinth-level-meter__bar {
	transform-origin: right center;
}

@media (prefers-reduced-motion: reduce) {
	.plinth-level-meter__bar {
		transition: none;
	}
}
</style>
