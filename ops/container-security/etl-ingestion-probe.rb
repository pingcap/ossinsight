require 'json'
raise 'Not the isolated fixture database' unless ENV.fetch('CONTAINER_SECURITY_TEST') == 'isolated' &&
  ActiveRecord::Base.connection_db_config.database == 'ossinsight_container_test'
connection = ActiveRecord::Base.connection
raise 'Rails connection is not encrypted' if connection.select_rows("SHOW SESSION STATUS LIKE 'Ssl_cipher'").first.last.empty?

class FixtureFetch < FetchEvent
  def get_response(page)
    events = [page, page + 1].map do |id|
      { 'id' => id.to_s, 'type' => 'WatchEvent', 'created_at' => '2026-01-02T03:04:05Z',
        'repo' => { 'id' => 42, 'name' => 'security-fixture/repository' },
        'actor' => { 'id' => 43, 'login' => 'security-fixture' }, 'payload' => { 'action' => 'started' } }
    end
    JSON.generate(events)
  end
end
2.times do
  fetcher = FixtureFetch.new(100, 'synthetic-unused-token')
  fetcher.run
  raise 'Completed poll was not recorded' unless fetcher.completed_poll
end
raise 'Intra-poll or repeated-poll duplicates were inserted' unless GithubEvent.count == 4 && EventLog.count == 4
raise 'Event parsing changed' unless GithubEvent.where(type: 'WatchEvent', repo_name: 'security-fixture/repository').count == 4
# Exercise archive replay against the schema and grants used by the Rails worker.
require Rails.root.join('lib/importer').to_s
class FixtureArchive < Importer
  def initialize(raw, event_model: GithubEvent)
    super('2026-01-02-3.json.gz', event_model: event_model)
    @fixture = raw
  end

  def download!
    @json_stream = @fixture
  end
end

def fixture_event(id, type = 'WatchEvent', at = '2026-01-02T03:04:05Z')
  { 'id' => id.to_s, 'type' => type, 'created_at' => at,
    'repo' => { 'id' => 42, 'name' => 'security-fixture/repository' },
    'actor' => { 'id' => 43, 'login' => 'security-fixture' }, 'payload' => {} }
end

def archive_data(*events)
  events.map { |event| JSON.generate(event) }.join("\n")
end

archive = archive_data(fixture_event(1), fixture_event(91), fixture_event(91),
                       fixture_event(91, 'PushEvent'), fixture_event(91, 'WatchEvent', '2026-01-02T03:05:00Z'))
2.times { FixtureArchive.new(archive).run! }
raise 'Replaying an archive changed an existing event or dropped a distinct event' unless GithubEvent.count == 7
raise 'Live event rows lost their original fields' unless GithubEvent.where(id: 1, action: 'started').count == 1
FixtureArchive.new(archive, event_model: LegacyGithubEvent).run!
raise 'Archive lookup used a different target from its insert' unless LegacyGithubEvent.count == 4 && GithubEvent.count == 7

%w[insert_all upsert_all].each_with_index do |mode, index|
  id = 94 + index
  ENV[mode] = '1'
  begin
    2.times { FixtureArchive.new(archive_data(fixture_event(1), fixture_event(id))).run! }
    raise 'Explicit write mode duplicated events' unless GithubEvent.where(id: id).count == 1
    raise 'Explicit write mode changed existing events' unless GithubEvent.where(id: 1, action: 'started').count == 1
  ensure
    ENV.delete(mode)
  end
end

class ConcurrentFixtureFetch < FetchEvent
  def get_response(_page)
    JSON.generate([fixture_event(92)])
  end
end
# Each worker checks out its own database connection. Fresh events can arrive
# from the poller and two overlapping archive runs in any order.
workers = [
  -> { FixtureArchive.new(archive_data(fixture_event(92))).run! },
  -> { FixtureArchive.new(archive_data(fixture_event(92))).run! },
  -> { ConcurrentFixtureFetch.new(100, 'synthetic-unused-token').run },
]
ready, start = Queue.new, Queue.new
threads = workers.map do |worker|
  Thread.new do
    ActiveRecord::Base.connection_pool.with_connection do
      ready << true
      start.pop
      worker.call
    end
  end
end
workers.size.times { ready.pop }
workers.size.times { start << true }
threads.each(&:value)
raise 'Concurrent sources must record one event and one live receipt' unless GithubEvent.where(id: 92).count == 1 && EventLog.where(id: 92).count == 1

rollback_event = FixtureFetch.new(100, 'synthetic-unused-token').parse_event(fixture_event(93))
interrupted = Class.new(StandardError)
begin
  GithubEvent.append_missing([rollback_event]) do
    EventLog.insert_all([{id: 93, created_at: Time.now}])
    raise interrupted
  end
rescue interrupted
  raise 'Partial batch committed' if GithubEvent.exists?(id: 93) || EventLog.exists?(id: 93)
end
before = GithubEvent.count
begin
  FixtureArchive.new(nil).run!
  raise 'Missing archive incorrectly reported success'
rescue IOError
  raise 'Missing archive changed warehouse rows' unless GithubEvent.count == before
end
begin
  FixtureArchive.new('invalid archive').run!
  raise 'Malformed archive incorrectly reported success'
rescue Yajl::ParseError
  raise 'Malformed archive changed warehouse rows' unless GithubEvent.count == before
end
class FailedFixtureFetch < FetchEvent
  def get_response(_page)
    nil
  end
end
failed = FailedFixtureFetch.new(100, 'synthetic-unused-token')
failed.run
raise 'Failed poll was marked successful' if failed.completed_poll
schema = Object.new.extend(SchemaDumpingHelper).dump_table_schema('event_logs')
raise 'Schema dump failed after adapter upgrade' unless schema.include?('event_logs')
raise 'Schema dump included unrelated tables' if schema.include?('create_table "github_events"')
require 'rake'
load Rails.root.join('lib/tasks/import.rake')
import_collections = Rake::Task['gh:load_collection']
import_collections.execute
ENV['FORCE'] = '1'
begin
  import_collections.execute
ensure
  ENV.delete('FORCE')
end
visibility = Collection.where(id: [81001, 81002, 81003]).order(:id).pluck(:public)
raise 'Collection import changed publication status' unless visibility == [false, true, false]
WorkerHeartbeat.mark!
raise 'Worker heartbeat was not healthy' unless WorkerHeartbeat.healthy?
puts JSON.generate({rails: Rails.version, adapter: connection.adapter_name, encrypted: true,
                    rows: GithubEvent.count, repeatedPollDeduplicated: true, schemaDump: true, heartbeat: true})
