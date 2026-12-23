// Test hook attached only to the generated tone uploads of the disposable Newman stack.
const asset = pm.response.json().videoAssetId;
const episode = pm.variables.get('fixtureEpisodeId');
const base = pm.variables.get('baseUrl');
const route = '/api/v1/admin/video-assets/' + asset;
const token = pm.variables.get('adminToken') || pm.variables.get('adminAccessToken');
const deadline = Date.now() + 60000;
const cue = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n[Âm thử]\n';

pm.test('Generated clip has a reviewed Vietnamese cue', function (done) {
    function request(path, expected, next, method = 'GET', type, raw) {
        const header = {Authorization: 'Bearer ' + token};
        if (type) header['Content-Type'] = type;
        pm.sendRequest({url: base + path, method, header, body: raw && {mode: 'raw', raw}}, (error, res) => {
            try {
                pm.expect(error).to.not.exist;
                if (path === route + '/preview' && res.code === 404 && Date.now() < deadline) {
                    return setTimeout(preview, 500);
                }
                pm.expect(res.code).to.equal(expected);
                next(res);
            } catch (failure) {
                done(failure);
            }
        });
    }

    function preview() {
        request(route + '/preview', 200, response => {
            const info = response.json();
            pm.expect(info.videoAssetId).to.equal(asset);
            pm.expect(info.episodeId).to.equal(episode);
            pm.expect(info.tracks).to.eql([]);
            pm.expect(info.hlsManifestUrl).to.equal('/hls/admin/video-assets/' + asset + '/master.m3u8');
            request(info.hlsManifestUrl, 200, playlist => {
                pm.expect(playlist.text()).to.match(/^#EXTM3U/);
                binding(info, fields => upload(info, fields));
            });
        });
    }

    function binding(info, next) {
        request(route + '/subtitles', 200, response => {
            const {videoAssetId, tracks, ...fields} = response.json();
            pm.expect(videoAssetId).to.equal(asset);
            pm.expect(fields.episodeId).to.equal(episode);
            pm.expect(fields.attempt).to.equal(info.attempt);
            next(fields);
        });
    }

    function upload(info, fields) {
        const metadata = {...fields, language: 'vi', label: 'Việt', default: true, forced: false,
            sourceFormat: 'VTT', rightsNote: 'Generated test pattern and tone'};
        const body = '--vodfixture\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n'
            + JSON.stringify(metadata) + '\r\n--vodfixture\r\nContent-Disposition: form-data; name="file"; '
            + 'filename="vi.vtt"\r\n\r\n' + cue + '\r\n--vodfixture--\r\n';
        request(route + '/subtitles', 201, response => {
            const track = response.json().id;
            binding(info, current => {
                request(route + '/subtitles/preview/' + current.setRevision + '/' + track, 200, draft => {
                    pm.expect(draft.text()).to.include('[Âm thử]');
                    const review = {...current, mode: 'SIDECAR', decision: 'APPROVE', cutIdentity: asset,
                        rightsReference: 'Generated test pattern', qaScope: 'Synthetic tone only',
                        flagDispositions: [], sourceMethods: ['HUMAN'], hardsubConfirmed: false,
                        samples: [{startMs: 0, endMs: 1000, disposition: 'Fixture cue verified'}]};
                    request(route + '/vietsub-review', 200, result => {
                        pm.expect(result.json().status).to.equal('APPROVED');
                        done();
                    }, 'PUT', 'application/json', JSON.stringify(review));
                });
            });
        }, 'POST', 'multipart/form-data; boundary=vodfixture', body);
    }

    pm.expect(pm.response.code).to.equal(202);
    pm.expect(asset).to.be.a('string');
    preview();
});
