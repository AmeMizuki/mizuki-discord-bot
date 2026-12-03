const axios = require('axios');

function proxyImageUrl(url) {
	const prefix = 'https://i.pximg.net/';
	return url?.startsWith(prefix) ? `https://www.phixiv.net/i/${url.slice(prefix.length)}` : null;
}

class PixivService {
	constructor() {
		this.urlRegex = /https?:\/\/(?:www\.)?pixiv\.net\/(?:en\/)?artworks\/(\d+)/g;
		this.idRegex = /https?:\/\/(?:www\.)?pixiv\.net\/(?:en\/)?artworks\/(\d+)/;
	}

	detectUrls(content) {
		const matches = content.match(this.urlRegex);
		return matches || [];
	}

	async processUrl(url) {
		const idMatch = url.match(this.idRegex);
		if (!idMatch) {
			return this.fallback(url);
		}
		const artworkId = idMatch[1];

		try {
			const illustResponse = await axios.get(`https://www.pixiv.net/ajax/illust/${artworkId}`, {
				headers: {
					'Referer': `https://www.pixiv.net/artworks/${artworkId}`,
					'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36',
				},
				timeout: 10000,
			});

			const illustData = illustResponse.data.body;

			// Type 2 is Ugoira (GIF)
			if (illustData.illustType === 2) {
				return this.fallback(url);
			}

			// Type 0 (illust) and 1 (manga)
			const pagesResponse = await axios.get(`https://www.pixiv.net/ajax/illust/${artworkId}/pages`, {
				headers: {
					'Referer': `https://www.pixiv.net/artworks/${artworkId}`,
					'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/104.0.0.0 Safari/537.36',
				},
				timeout: 10000,
			});
			const pages = pagesResponse.data.body;

			const imageUrls = pages.map(page => proxyImageUrl(page.urls.regular || page.urls.original)).filter(Boolean);
			if (imageUrls.length === 0) {
				const imageUrl = proxyImageUrl(illustData.urls?.regular || illustData.urls?.original);
				if (!imageUrl) {
					return this.fallback(url);
				}
				imageUrls.push(imageUrl);
			}

			return {
				type: 'pixiv_embed',
				data: {
					title: illustData.title,
					description: illustData.description,
					author: illustData.userName,
					authorUrl: `https://www.pixiv.net/users/${illustData.userId}`,
					url: url,
					imageUrls: imageUrls,
					pageCount: imageUrls.length,
					bookmarkCount: illustData.bookmarkCount,
				},
			};
		}
		catch (error) {
			console.error('Pixiv API error:', error);
			return this.fallback(url);
		}
	}

	fallback(url) {
		const convertedUrl = url.replace('pixiv.net', 'phixiv.net');
		return {
			type: 'fallback',
			content: convertedUrl,
		};
	}
}

module.exports = PixivService;