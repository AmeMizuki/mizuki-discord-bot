const axios = require('axios');
const cheerio = require('cheerio');
const { EmbedBuilder } = require('discord.js');
const { createTranslatedTweetEmbed } = require('../../utils/embedBuilder');

const IMAGE_URL = /^[^?#]*\.(?:gif|webp)(?:[?#]|$)/i;
const IMAGE_CDN_URL = /^https:\/\/(?:(?:pbs|video)\.twimg\.com|media\.fxtwitter\.com|gifs\.vxtwitter\.com)\//i;
const X_GIF_VIDEO_URL = /^https:\/\/video\.twimg\.com\/tweet_video\/[^/?#]+\.mp4(?:[?#]|$)/i;
const DISCORD_USER_AGENT = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';

function isGif(media) {
	return media.type === 'gif' || media.type === 'animated_gif' || X_GIF_VIDEO_URL.test(media.url);
}

// Matches twitter.com/x.com and their FxEmbed mirrors, with or without a handle
// (`/user/status/1`, `/i/web/status/1`, `/status/1`, `/user/status/1/ja`).
const TWEET_URL_REGEX = /(?:twitter\.com|x\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com|twittpr\.com)((?:\/[^/?#]+)*)\/(?:status|statuses)\/(\d+)/i;

function parseTweetUrl(url) {
	const match = url.match(TWEET_URL_REGEX);
	if (!match) {
		return null;
	}

	const handle = match[1].split('/').filter(segment => segment && segment !== 'i' && segment !== 'web').pop();

	return { screenName: handle || null, tweetId: match[2] };
}

function getTweetIdFromUrl(url) {
	const parsed = parseTweetUrl(url);
	return parsed ? parsed.tweetId : null;
}

function buildTranslatedTweetUrl(tweet, language) {
	return `https://fixupx.com/${tweet.screenName || 'i'}/status/${tweet.tweetId}/${language}`;
}

function convertVxTwitterData(vxData) {
	return {
		id: vxData.id || null,
		url: vxData.tweetURL || null,
		text: vxData.text || null,
		author: {
			id: vxData.user_id || null,
			name: vxData.user_name || null,
			screen_name: vxData.user_screen_name || null,
			avatar_url: vxData.user_profile_image_url || null,
		},
		created_timestamp: vxData.date_epoch || null,
		likes: vxData.likes || 0,
		retweets: vxData.retweets || 0,
		replies: vxData.replies || 0,
		views: vxData.views || null,
		color: vxData.color || null,
		media: convertVxTwitterMedia(vxData.media_extended),
	};
}

function convertVxTwitterMedia(mediaExtended) {
	if (!mediaExtended || !Array.isArray(mediaExtended)) {
		return null;
	}

	const photos = [];
	const videos = [];
	const all = [];

	mediaExtended.forEach(item => {
		if (item.type === 'image') {
			const photo = {
				url: item.url,
				width: item.width || null,
				height: item.height || null,
				type: 'photo',
			};
			photos.push(photo);
			all.push(photo);
		}
		else if (item.type === 'video' || item.type === 'gif') {
			const video = {
				url: item.url,
				thumbnail_url: item.thumbnail_url || null,
				width: item.width || null,
				height: item.height || null,
				type: item.type,
			};
			videos.push(video);
			all.push(video);
		}
	});

	const media = { all };
	if (photos.length > 0) {
		media.photos = photos;
	}
	if (videos.length > 0) {
		media.videos = videos;
	}

	return all.length > 0 ? media : null;
}

async function fetchTranslatedTweet(tweetId, language) {
	const { default: fetch } = await import('node-fetch');

	try {
		const response = await fetch(`https://api.fxtwitter.com/status/${tweetId}/${language}`, { timeout: 7000 });
		if (!response.ok) {
			return null;
		}

		const data = await response.json();
		return data.code === 200 ? data.tweet : null;
	}
	catch (error) {
		console.warn(`Failed to fetch translated tweet ${tweetId}: ${error.message}`);
		return null;
	}
}

async function probeAnimatedImage(url) {
	try {
		const response = await axios.get(url, {
			responseType: 'stream',
			timeout: 5000,
			signal: AbortSignal.timeout(5000),
			validateStatus: status => status === 200 || status === 206,
			headers: {
				'User-Agent': DISCORD_USER_AGENT,
				Range: 'bytes=0-20',
			},
		});

		const type = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
		const length = type === 'image/gif' ? 6 : type === 'image/webp' ? 21 : 0;
		if (length === 0) {
			response.data.destroy();
			return null;
		}

		const header = Buffer.alloc(length);
		let offset = 0;
		for await (const chunk of response.data) {
			offset += chunk.copy(header, offset);
			if (offset === length) break;
		}
		if (offset < length) return null;

		const valid = type === 'image/gif'
			? /^GIF8[79]a$/.test(header.toString('ascii'))
			: header.toString('ascii', 0, 4) === 'RIFF'
				&& header.toString('ascii', 8, 16) === 'WEBPVP8X'
				&& (header[20] & 0x02) !== 0;
		return valid ? response.request?.res?.responseUrl || url : null;
	}
	catch (error) {
		error.response?.data?.destroy();
		return null;
	}
}

async function getAnimatedPreviewUrl(originalUrl, mediaNumber = 1) {
	const tweet = originalUrl && parseTweetUrl(originalUrl);
	if (!tweet) return null;
	return probeAnimatedImage(`https://d.fixupx.com/${tweet.screenName || 'i'}/status/${tweet.tweetId}/video/${mediaNumber}`);
}

async function getFixVxImageUrl(originalUrl, mediaNumber) {
	const tweet = originalUrl && parseTweetUrl(originalUrl);
	if (!tweet) return null;

	try {
		const { data } = await axios.get(`https://fixvx.com/${tweet.screenName || 'i'}/status/${tweet.tweetId}/${mediaNumber}`, {
			timeout: 5000,
			signal: AbortSignal.timeout(5000),
			headers: { 'User-Agent': DISCORD_USER_AGENT },
		});
		// Use the image FixVX gives Discord, not the source MP4 or the post URL.
		const imageUrl = cheerio.load(data)('meta[property="og:image"]').attr('content');
		return imageUrl && new URL(imageUrl).protocol === 'https:' ? imageUrl : null;
	}
	catch {
		return null;
	}
}

async function getTweetMedia(tweetData, originalUrl) {
	const imageUrls = (tweetData?.media?.photos || []).map(photo => photo.url);
	const previewLinks = [];
	for (const [index, video] of (tweetData?.media?.videos || []).entries()) {
		const isImageUrl = IMAGE_URL.test(video.url);
		if (!isImageUrl && !isGif(video)) {
			if (video.url) previewLinks.push(`[Preview](${video.url})`);
			continue;
		}

		// FixupX indexes all media, including photos, rather than just videos.
		const mediaIndex = tweetData.media.all?.findIndex(media => media === video || (video.url && media.url === video.url)) ?? -1;
		const mediaNumber = (mediaIndex < 0 ? index : mediaIndex) + 1;
		const imageUrl = (isImageUrl && IMAGE_CDN_URL.test(video.url) && await probeAnimatedImage(video.url))
			|| await getAnimatedPreviewUrl(originalUrl, mediaNumber)
			|| await getFixVxImageUrl(originalUrl, mediaNumber);
		if (imageUrl) imageUrls.push(imageUrl);
	}
	return { imageUrls, previewLinks };
}

// Translation text stays in the first embed; GIFs and regular video previews use separate paths.
async function buildTranslatedTweetMessage(tweetId, language) {
	const translatedTweet = await fetchTranslatedTweet(tweetId, language);
	const translatedText = translatedTweet?.translation?.text;
	if (!translatedText) {
		return null;
	}

	let quote = translatedTweet.quote;
	if (quote?.url && !quote.translation?.text) {
		const quoteId = quote.id || getTweetIdFromUrl(quote.url);
		if (quoteId) {
			const translatedQuote = await fetchTranslatedTweet(quoteId, language);
			if (translatedQuote?.translation?.text) {
				quote = { ...quote, translation: translatedQuote.translation };
			}
		}
	}
	if (quote?.translation?.text) {
		quote = { ...quote, text: quote.translation.text };
	}

	const embed = await createTranslatedTweetEmbed({ ...translatedTweet, text: translatedText }, translatedTweet.url, quote);
	const embeds = [embed];
	let firstPhoto = true;
	const previewLinks = [];
	for (const [tweet, url] of [[translatedTweet, translatedTweet.url], [quote, quote?.url || translatedTweet.url]]) {
		const media = await getTweetMedia(tweet, url);
		previewLinks.push(...media.previewLinks);
		const { imageUrls } = media;
		for (const imageUrl of imageUrls) {
			const imageEmbed = firstPhoto ? embed : new EmbedBuilder().setColor(embed.data.color);
			imageEmbed.setImage(imageUrl).setURL(url);
			if (!firstPhoto) embeds.push(imageEmbed);
			firstPhoto = false;
		}
	}
	return { text: previewLinks.join('\n') || undefined, embeds };
}

async function fetchTweetData(tweetId) {
	const { default: fetch } = await import('node-fetch');

	try {
		const fxApiUrl = `https://api.fxtwitter.com/status/${tweetId}`;
		const fxResponse = await fetch(fxApiUrl, { timeout: 5000 });

		if (fxResponse.ok) {
			const fxData = await fxResponse.json();
			if (fxData.code === 200) {
				const tweet = fxData.tweet;
				if (
					tweet.media &&
					tweet.media.videos &&
					tweet.media.videos.length > 0 &&
					!tweet.media.videos[0].url &&
					!isGif(tweet.media.videos[0])
				) {
					console.warn(`Fxtwitter API failed to provide video URL for tweet ID: ${tweetId}. Trying vxtwitter.`);
					throw new Error('Fxtwitter video link is missing');
				}
				return { data: tweet, source: 'fxtwitter' };
			}
			console.warn(`Fxtwitter API returned error code ${fxData.code}: ${fxData.message} for tweet ID: ${tweetId}`);
		}
		else {
			console.warn(`Fxtwitter API HTTP error! status: ${fxResponse.status} for tweet ID: ${tweetId}`);
		}
	}
	catch (error) {
		console.warn(`Fxtwitter API failed, trying vxtwitter as backup: ${error.message}`);
	}

	try {
		const vxApiUrl = `https://api.vxtwitter.com/i/status/${tweetId}`;
		const vxResponse = await fetch(vxApiUrl, { timeout: 5000 });

		if (!vxResponse.ok) {
			console.error(`Vxtwitter API HTTP error! status: ${vxResponse.status} for tweet ID: ${tweetId}`);
			return { data: null, source: 'vxtwitter' };
		}

		const contentType = vxResponse.headers.get('content-type');
		if (!contentType || !contentType.includes('application/json')) {
			console.error(`Vxtwitter API returned non-JSON response for tweet ID: ${tweetId}`);
			return { data: null, source: 'vxtwitter' };
		}

		const vxData = await vxResponse.json();

		if (vxData.error || !vxData.user_screen_name) {
			console.error(`Vxtwitter API returned invalid data for tweet ID: ${tweetId}`);
			return { data: null, source: 'vxtwitter' };
		}

		const convertedData = convertVxTwitterData(vxData);
		// console.log(`Successfully fetched tweet data from Vxtwitter API (backup) for tweet ID: ${tweetId}`);
		return { data: convertedData, source: 'vxtwitter' };
	}
	catch (error) {
		console.error('Error fetching tweet data from both Fxtwitter and Vxtwitter APIs:', error.message);
		return null;
	}
}

module.exports = {
	getTweetIdFromUrl,
	parseTweetUrl,
	buildTranslatedTweetUrl,
	fetchTweetData,
	buildTranslatedTweetMessage,
	getAnimatedPreviewUrl,
	getTweetMedia,
	convertVxTwitterData,
};