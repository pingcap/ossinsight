require 'open-uri'
require 'net/http'
require 'openssl'
require 'zlib'
require 'time'

class Importer
  attr_reader :filename, :url, :cache_dir, :batch_at, :import_log, :events, :raw_events, :dump_dir

  BOOL_ATTRS = %w[pr_merged]
  EXTRACT_ATTRS = %w[
    repo_id 
    repo_name 
    actor_id 
    actor_login 
    language 
    additions 
    deletions 
    action 
    number 
    commit_id 
    comment_id 
    org_login 
    org_id 
    state 
    closed_at 
    comments 
    pr_merged_at 
    pr_merged 
    pr_changed_files 
    pr_review_comments 
    pr_or_issue_id 
    event_day 
    event_month 
    event_year 
    push_size 
    push_distinct_size
  ]


  def initialize(filename, cache_dir = nil, event_model: GithubEvent)
    unless filename.is_a?(String) && /\A\d{4}-\d{2}-\d{2}-(?:[01]?\d|2[0-3])\.json\.gz\z/.match?(filename)
      raise ArgumentError, 'An hourly GH Archive filename is required'
    end
    Date.iso8601(filename[0, 10])
    @event_model     = event_model
    @filename        = filename
    @cache_dir       = cache_dir || ENV['CACHE_DIR'] || Rails.root.join("cache/gharchives/").to_s
    @url             = "https://data.gharchive.org/#{filename}"
    @batch_at        = Time.now
    @import_log      = ImportLog.create!(filename: filename, start_batch_at: batch_at)
    @json_stream     = nil
    @events          = []
    @dump_dir        = ENV['DUMP_DIR'] || Rails.root.join("dumping-v3").to_s
  end

  def run!
    import_log.update(start_download_at: Time.now)
    download!
    raise IOError, "Hourly GH Archive file unavailable: #{filename}" if @json_stream.nil?
    import_log.update(end_download_at: Time.now)
    parse!
    import_log.update(start_import_at: Time.now)
    import!
    import_log.update(end_import_at: Time.now)
  end

  def parse!
    puts "start parse json data ..."
    Yajl::Parser.parse(@json_stream) do |event|
      repo_id = event.dig("repo", "id") || 0
      repo_name = event.dig("repo", "name") || ''

      language = event.dig("payload", "pull_request", "base", "repo", "language") || ''
      actor_id = event.dig("actor", 'id') || 0
      actor_login = event.dig("actor", "login") || ''
      action = event.dig("payload", "action") || ''
      additions = event.dig("payload", "pull_request", "additions") || 0
      deletions = event.dig("payload", "pull_request", "deletions") || 0
      commit_id = event.dig("payload", "comment", "commit_id") || ''
      comment_id = event.dig("payload", "comment", "id") || 0
      org_id = event.dig("org", "id") if event["org"]
      org_login = event.dig("org", "login") if event["org"]
      org_id = org_id || 0
      org_login = org_login || ''


      number = event.dig("payload", "issue", "number") || event.dig("payload", "pull_request", "number") || event.dig("payload", "number") || 0 # payload.issue.number? // .payload.pull_request.number? // .payload.number?
      
      # x.payload.pull_request.merged
      pr_merged = event.dig("payload", "pull_request", "merged") || 0

      # x.payload.[pull_request/issue].state
      state = event.dig("payload", "pull_request", "state") ||
        event.dig("payload", "issue", "state") || ''

       # x.payload.[pull_request/issue].closed_at
      closed_at = event.dig("payload", "pull_request", "closed_at") ||
        event.dig("payload", "issue", "closed_at") || '1970-01-01 00:00:00'

      # x.payload.pull_request.merged_at
      pr_merged_at = event.dig("payload", "pull_request", "merged_at") || '1970-01-01 00:00:00'

      comments = event.dig("payload", "pull_request", "comments") ||
        event.dig("payload", "issue", "comments") || 0

      pr_or_issue_id = event.dig("payload", "pull_request", "id") ||
        event.dig("payload", "issue", "id") || 0

      push_size = event.dig("payload", "size") || 0
      push_distinct_size = event.dig("payload", "distinct_size") || 0

      pr_changed_files = event.dig("payload", "pull_request", "changed_files") || 0
      pr_review_comments = event.dig("payload", "pull_request", "review_comments") || 0

      creator_user_login = event.dig("payload", "comment", "user", "login") ||
        event.dig("payload", "review", "user", "login") ||
        event.dig("payload", "issue", "user", "login") ||
        event.dig("payload", "pull_request", "user", "login") || ''

      creator_user_id = event.dig("payload", "comment", "user", "id") ||
        event.dig("payload", "review", "user", "id") ||
        event.dig("payload", "issue", "user", "id") ||
        event.dig("payload", "pull_request", "user", "id") || 0

      pr_or_issue_created_at = event.dig("payload", "issue", "created_at") ||
        event.dig("payload", "pull_request", "created_at") || '1970-01-01 00:00:00'


      date = event["created_at"].match(/((\d{4})-\d{2})-\d{2}/)
      event_day = date[0]
      event_month = [date[1], '01'].join("-")
      event_year = date[2]

      @events << {
        "repo_id" => repo_id, 
        "repo_name" => repo_name,
        "language" => language,
        "actor_id" => actor_id,
        "actor_login" => actor_login,
        "additions" => additions,
        "deletions" => deletions,
        "action" => action,
        "commit_id" => commit_id,
        "number" => number,
        "org_id" => org_id,
        "org_login" => org_login,
        "pr_merged" => pr_merged,
        "state" => state,
        "pr_merged_at" => pr_merged_at,
        "closed_at" => closed_at,
        "comments" => comments,
        "pr_or_issue_id" => pr_or_issue_id,
        "pr_changed_files" => pr_changed_files,
        "pr_review_comments" => pr_review_comments,
        "event_day" => event_day,
        "event_month" => event_month,
        "event_year" => event_year,
        'push_size' => push_size,
        'push_distinct_size' => push_distinct_size,
        "id" => event["id"],
        "type" => event["type"],
        "created_at" => event["created_at"],
        "pr_or_issue_created_at" => pr_or_issue_created_at,
        "creator_user_id" => creator_user_id,
        "creator_user_login" => creator_user_login
      }
    end
  end

  def download!
    gz = nil
    begin
      puts "start downloading, cache miss, request url: #{url}"
      Retryable.retryable(tries: 5, on: [Timeout::Error, Net::OpenTimeout, OpenURI::HTTPError]) do
        gz = URI.open(url, open_timeout: 10, read_timeout: 60,
                      ssl_verify_mode: OpenSSL::SSL::VERIFY_PEER, redirect: false)
      end
    rescue OpenURI::HTTPError => error
      raise unless error.io.respond_to?(:status) && error.io.status.first == '404'
      puts "skip 404 file: #{url}"
    else
      Zlib::GzipReader.wrap(gz) { |reader| @json_stream = reader.read } if gz
    ensure
      gz.close if gz && !gz.closed?
    end
  end

  # Default is insert_missing: the live poller (Realtime) already holds most
  # of every hour, and since 2026-09-01 nothing may delete or blindly re-add
  # what it captured. insert_all / upsert_all remain for loading a range
  # that is known to be empty.
  def import!
    if ENV['upsert_all']
      upsert_all
    elsif ENV['insert_all']
      insert_all
    else
      insert_missing
    end
  end

  # Limit each transaction and release the ingestion lock between batches.
  def insert_missing
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    inserted = events.each_slice(1000).sum { |batch| @event_model.append_missing(batch) }
    elapsed = Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
    skipped = events.size - inserted
    percent = events.empty? ? 0.0 : 100.0 * skipped / events.size
    puts format('archive %s: %d events, %d already stored or repeated (%.1f%%), inserted %d in %.1fs',
                filename, events.size, skipped, percent, inserted, elapsed)
  end

  def upsert_all
    puts "start insert #{events.count} records into DB using upsert_all ..."
    events.each_slice(90000) do |es|
      puts 'bulk insert 90000 records'
      @event_model.upsert_all(es)
    end
  end

  def insert_all
    puts "start insert #{events.count} records into DB using insert_all ..."
    events.each_slice(90000) do |es|
      puts 'bulk insert 90000 records'
      @event_model.insert_all(es)
    end
  end
end
